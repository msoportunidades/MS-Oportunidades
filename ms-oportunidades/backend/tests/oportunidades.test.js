jest.mock('../src/config/db', () => ({ query: jest.fn() }));
jest.mock('../src/repositories/oportunidades.repository');

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const repo = require('../src/repositories/oportunidades.repository');
const oportunidadesRoutes = require('../src/routes/oportunidades.routes');
const { obtenerInstitucion } = require('../src/services/instituciones.client');

const SECRET = 'secreto-pruebas-oportunidades';
const UUID = '550e8400-e29b-41d4-a716-446655440001';

const datosValidos = {
  nombre: 'Suministro de equipos de cómputo',
  institucion_id: 'inst-1',
  valor_estimado: 450000000,
  fecha_limite_oferta: '2026-12-15',
};

const firmar = (rol = 'comercial', id = 'USR-001') =>
  jwt.sign({ id, rol }, SECRET, { expiresIn: '1h' });

function crearApp() {
  const app = express();
  app.use(express.json());
  app.use('/oportunidades', oportunidadesRoutes);
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    res.status(err.status || 500).json({ error: err.message });
  });
  return app;
}

let app;
let envOriginal;

beforeAll(() => {
  envOriginal = {
    JWT_SECRET: process.env.JWT_SECRET,
    INSTITUCIONES_MOCK: process.env.INSTITUCIONES_MOCK,
    MS_INSTITUCIONES_URL: process.env.MS_INSTITUCIONES_URL,
  };
  app = crearApp();
});

afterAll(() => {
  for (const [clave, valor] of Object.entries(envOriginal)) {
    if (valor === undefined) delete process.env[clave];
    else process.env[clave] = valor;
  }
});

beforeEach(() => {
  jest.resetAllMocks();
  process.env.JWT_SECRET = SECRET;
  process.env.INSTITUCIONES_MOCK = 'true';
});

describe('I-10 · POST /oportunidades (crear)', () => {
  test('con datos válidos crea la oportunidad (201) y el responsable sale del JWT', async () => {
    repo.crear.mockImplementation(async (d) => ({
      id: UUID,
      etapa: 'deteccion',
      ...d,
    }));

    const res = await request(app)
      .post('/oportunidades')
      .set('Authorization', `Bearer ${firmar('comercial', 'USR-777')}`)
      .send({ ...datosValidos, responsable_id: 'HACKER', etapa: 'adjudicada' });

    expect(res.status).toBe(201);
    expect(res.body.etapa).toBe('deteccion');
    expect(res.body.responsable_id).toBe('USR-777');

    const enviado = repo.crear.mock.calls[0][0];
    expect(enviado).toMatchObject({
      nombre: datosValidos.nombre,
      institucion_id: 'inst-1',
      valor_estimado: 450000000,
      responsable_id: 'USR-777',
    });
    // La etapa nunca se manda: la tabla la pone en 'deteccion'
    expect(enviado).not.toHaveProperty('etapa');
  });

  test.each([
    'nombre',
    'institucion_id',
    'valor_estimado',
    'fecha_limite_oferta',
  ])('si falta %s responde 400 indicando el campo', async (campo) => {
    const cuerpo = { ...datosValidos };
    delete cuerpo[campo];

    const res = await request(app)
      .post('/oportunidades')
      .set('Authorization', `Bearer ${firmar()}`)
      .send(cuerpo);

    expect(res.status).toBe(400);
    expect(res.body.error).toContain(campo);
    expect(repo.crear).not.toHaveBeenCalled();
  });

  test('valor_estimado negativo responde 400', async () => {
    const res = await request(app)
      .post('/oportunidades')
      .set('Authorization', `Bearer ${firmar()}`)
      .send({ ...datosValidos, valor_estimado: -5 });

    expect(res.status).toBe(400);
    expect(repo.crear).not.toHaveBeenCalled();
  });

  test.each(['2027-02-30', '15/12/2026', 'mañana'])(
    'fecha_limite_oferta inválida (%s) responde 400',
    async (fecha) => {
      const res = await request(app)
        .post('/oportunidades')
        .set('Authorization', `Bearer ${firmar()}`)
        .send({ ...datosValidos, fecha_limite_oferta: fecha });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('fecha_limite_oferta');
      expect(repo.crear).not.toHaveBeenCalled();
    },
  );

  test('sin token responde 401', async () => {
    const res = await request(app).post('/oportunidades').send(datosValidos);
    expect(res.status).toBe(401);
  });

  test('un rol de solo consulta responde 403', async () => {
    const res = await request(app)
      .post('/oportunidades')
      .set('Authorization', `Bearer ${firmar('consulta')}`)
      .send(datosValidos);

    expect(res.status).toBe(403);
    expect(repo.crear).not.toHaveBeenCalled();
  });
});

describe('I-10 · errores de MS-Instituciones al crear', () => {
  test('institución inexistente responde 422 con mensaje claro', async () => {
    const res = await request(app)
      .post('/oportunidades')
      .set('Authorization', `Bearer ${firmar()}`)
      .send({ ...datosValidos, institucion_id: 'inst-99' });

    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/inst-99.*no existe/);
    expect(repo.crear).not.toHaveBeenCalled();
  });

  test('servicio caído responde 503', async () => {
    const res = await request(app)
      .post('/oportunidades')
      .set('Authorization', `Bearer ${firmar()}`)
      .send({ ...datosValidos, institucion_id: 'inst-caida' });

    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/no está disponible/);
    expect(repo.crear).not.toHaveBeenCalled();
  });
});

describe('I-10 · GET /oportunidades (listar y filtrar)', () => {
  test('pasa todos los filtros y la paginación al repositorio', async () => {
    repo.listar.mockResolvedValue({ data: [], total: 0, page: 2, limit: 5 });

    const res = await request(app)
      .get('/oportunidades')
      .query({
        etapa: 'oferta',
        institucion_id: 'inst-1',
        responsable_id: 'USR-001',
        fecha_limite_desde: '2026-12-01',
        fecha_limite_hasta: '2026-12-31',
        page: 2,
        limit: 5,
      })
      .set('Authorization', `Bearer ${firmar()}`);

    expect(res.status).toBe(200);
    expect(repo.listar).toHaveBeenCalledWith({
      etapa: 'oferta',
      institucionId: 'inst-1',
      responsableId: 'USR-001',
      fechaLimiteDesde: '2026-12-01',
      fechaLimiteHasta: '2026-12-31',
      page: '2',
      limit: '5',
    });
  });

  test('sin resultados devuelve lista vacía (200)', async () => {
    repo.listar.mockResolvedValue({ data: [], total: 0, page: 1, limit: 10 });

    const res = await request(app)
      .get('/oportunidades?responsable_id=NO-EXISTE')
      .set('Authorization', `Bearer ${firmar()}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [], total: 0, page: 1, limit: 10 });
  });

  test('etapa inválida responde 400', async () => {
    const res = await request(app)
      .get('/oportunidades?etapa=inventada')
      .set('Authorization', `Bearer ${firmar()}`);

    expect(res.status).toBe(400);
    expect(repo.listar).not.toHaveBeenCalled();
  });

  test('fecha con formato inválido responde 400', async () => {
    const res = await request(app)
      .get('/oportunidades?fecha_limite_desde=01-12-2026')
      .set('Authorization', `Bearer ${firmar()}`);

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('fecha_limite_desde');
  });

  test('rango con desde posterior a hasta responde 400', async () => {
    const res = await request(app)
      .get(
        '/oportunidades?fecha_limite_desde=2026-12-31&fecha_limite_hasta=2026-12-01',
      )
      .set('Authorization', `Bearer ${firmar()}`);

    expect(res.status).toBe(400);
    expect(repo.listar).not.toHaveBeenCalled();
  });

  test('un rol de solo consulta sí puede listar (200)', async () => {
    repo.listar.mockResolvedValue({ data: [], total: 0, page: 1, limit: 10 });

    const res = await request(app)
      .get('/oportunidades')
      .set('Authorization', `Bearer ${firmar('consulta')}`);

    expect(res.status).toBe(200);
  });

  test('sin token responde 401', async () => {
    const res = await request(app).get('/oportunidades');
    expect(res.status).toBe(401);
  });
});

describe('I-10 · GET /oportunidades/:id', () => {
  test('devuelve la oportunidad (200)', async () => {
    repo.obtenerPorId.mockResolvedValue({ id: UUID, etapa: 'deteccion' });

    const res = await request(app)
      .get(`/oportunidades/${UUID}`)
      .set('Authorization', `Bearer ${firmar()}`);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(UUID);
  });

  test('si no existe responde 404', async () => {
    repo.obtenerPorId.mockResolvedValue(null);

    const res = await request(app)
      .get(`/oportunidades/${UUID}`)
      .set('Authorization', `Bearer ${firmar()}`);

    expect(res.status).toBe(404);
    expect(res.body.error).toContain(UUID);
  });
});

describe('I-10 · PUT /oportunidades/:id (editar)', () => {
  test('edita una oportunidad abierta (200) e ignora el cambio de etapa', async () => {
    repo.obtenerPorId.mockResolvedValue({ id: UUID, etapa: 'oferta' });
    repo.actualizar.mockResolvedValue({
      id: UUID,
      etapa: 'oferta',
      nombre: 'Nombre nuevo',
    });

    const res = await request(app)
      .put(`/oportunidades/${UUID}`)
      .set('Authorization', `Bearer ${firmar()}`)
      .send({ nombre: 'Nombre nuevo', etapa: 'adjudicada' });

    expect(res.status).toBe(200);
    expect(repo.actualizar).toHaveBeenCalledWith(UUID, {
      nombre: 'Nombre nuevo',
    });
  });

  test.each(['adjudicada', 'perdida'])(
    'una oportunidad cerrada en %s no se edita (422)',
    async (etapa) => {
      repo.obtenerPorId.mockResolvedValue({ id: UUID, etapa });

      const res = await request(app)
        .put(`/oportunidades/${UUID}`)
        .set('Authorization', `Bearer ${firmar()}`)
        .send({ nombre: 'Intento de edición' });

      expect(res.status).toBe(422);
      expect(res.body.error).toContain(etapa);
      expect(repo.actualizar).not.toHaveBeenCalled();
    },
  );

  test('si no existe responde 404', async () => {
    repo.obtenerPorId.mockResolvedValue(null);

    const res = await request(app)
      .put(`/oportunidades/${UUID}`)
      .set('Authorization', `Bearer ${firmar()}`)
      .send({ nombre: 'X' });

    expect(res.status).toBe(404);
    expect(repo.actualizar).not.toHaveBeenCalled();
  });

  test('nombre vacío responde 400', async () => {
    repo.obtenerPorId.mockResolvedValue({ id: UUID, etapa: 'deteccion' });

    const res = await request(app)
      .put(`/oportunidades/${UUID}`)
      .set('Authorization', `Bearer ${firmar()}`)
      .send({ nombre: '   ' });

    expect(res.status).toBe(400);
    expect(repo.actualizar).not.toHaveBeenCalled();
  });

  test('si cambia la institución y no existe responde 422', async () => {
    const res = await request(app)
      .put(`/oportunidades/${UUID}`)
      .set('Authorization', `Bearer ${firmar()}`)
      .send({ institucion_id: 'inst-99' });

    expect(res.status).toBe(422);
    expect(repo.actualizar).not.toHaveBeenCalled();
  });

  test('si MS-Instituciones está caído al editar responde 503', async () => {
    const res = await request(app)
      .put(`/oportunidades/${UUID}`)
      .set('Authorization', `Bearer ${firmar()}`)
      .send({ institucion_id: 'inst-caida' });

    expect(res.status).toBe(503);
    expect(repo.actualizar).not.toHaveBeenCalled();
  });

  test('un rol de solo consulta responde 403', async () => {
    const res = await request(app)
      .put(`/oportunidades/${UUID}`)
      .set('Authorization', `Bearer ${firmar('consulta')}`)
      .send({ nombre: 'X' });

    expect(res.status).toBe(403);
  });
});

describe('I-10 · cliente de MS-Instituciones (modo real, fetch simulado)', () => {
  let fetchOriginal;

  beforeEach(() => {
    fetchOriginal = global.fetch;
    global.fetch = jest.fn();
    process.env.INSTITUCIONES_MOCK = 'false';
    process.env.MS_INSTITUCIONES_URL = 'http://ms-instituciones.test';
  });

  afterEach(() => {
    global.fetch = fetchOriginal;
  });

  test('si la institución existe devuelve sus datos', async () => {
    global.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: 'inst-1', nombre: 'Ministerio' }),
    });

    await expect(obtenerInstitucion('inst-1')).resolves.toEqual({
      id: 'inst-1',
      nombre: 'Ministerio',
    });
    expect(global.fetch.mock.calls[0][0]).toBe(
      'http://ms-instituciones.test/instituciones/inst-1',
    );
  });

  test('si responde 404 devuelve null', async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 404 });
    await expect(obtenerInstitucion('inst-99')).resolves.toBeNull();
  });

  test('si responde con error del servidor lanza 503', async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 500 });
    await expect(obtenerInstitucion('inst-1')).rejects.toMatchObject({
      status: 503,
    });
  });

  test('si no hay conexión lanza 503', async () => {
    global.fetch.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(obtenerInstitucion('inst-1')).rejects.toMatchObject({
      status: 503,
    });
  });

  test('si MS_INSTITUCIONES_URL no está configurada lanza 503', async () => {
    delete process.env.MS_INSTITUCIONES_URL;
    await expect(obtenerInstitucion('inst-1')).rejects.toMatchObject({
      status: 503,
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});