const express = require('express');
const path = require('path');
const os = require('os');
const db = require('./db');

const APP_VERSION = process.env.APP_VERSION || 'v1';
const APP_COLOR = process.env.APP_COLOR || 'blue';
const SIMULATE_FAILURE = process.env.SIMULATE_FAILURE === 'true';
const STARTUP_DELAY_SECONDS = parseInt(process.env.STARTUP_DELAY_SECONDS || '0', 10);

// Momento de inicio del proceso (para calcular el tiempo transcurrido)
const START_TIME = Date.now();

// API_KEY consumida desde variable de entorno (provista por Secret de Kubernetes)
const API_KEY = process.env.API_KEY || '';

function isReady() {
  if (STARTUP_DELAY_SECONDS <= 0) return true;
  const elapsedSeconds = (Date.now() - START_TIME) / 1000;
  return elapsedSeconds >= STARTUP_DELAY_SECONDS;
}

function createApp() {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, 'public')));

  app.get('/health', (req, res) => {
    // Simula arranque lento: responde 503 hasta que haya pasado STARTUP_DELAY_SECONDS
    if (!isReady()) {
      const elapsed = ((Date.now() - START_TIME) / 1000).toFixed(1);
      return res.status(503).json({
        status: 'starting',
        reason: `Arranque en progreso — ${elapsed}s de ${STARTUP_DELAY_SECONDS}s requeridos`,
      });
    }
    if (SIMULATE_FAILURE || !db.canAccessDb()) {
      return res.status(500).json({ status: 'error', reason: 'fallo simulado o base de datos no accesible' });
    }
    res.status(200).json({ status: 'ok' });
  });

  app.get('/version', (req, res) => {
    res.status(200).json({
      version: APP_VERSION,
      color: APP_COLOR,
      hostname: os.hostname(),
      // Confirma que el Secret fue inyectado (solo muestra si está presente, no su valor)
      api_key_configured: API_KEY.length > 0,
    });
  });

  app.get('/api/products', (req, res) => {
    res.status(200).json(db.getAll());
  });

  app.get('/api/products/:id', (req, res) => {
    const product = db.getById(req.params.id);
    if (!product) return res.status(404).json({ error: 'producto no encontrado' });
    res.status(200).json(product);
  });

  app.post('/api/products', (req, res) => {
    const { name, sku, stock, price } = req.body || {};
    if (!name || !sku) {
      return res.status(400).json({ error: 'name y sku son obligatorios' });
    }
    const product = db.create({ name, sku, stock, price });
    res.status(201).json(product);
  });

  app.patch('/api/products/:id', (req, res) => {
    const updated = db.update(req.params.id, req.body || {});
    if (!updated) return res.status(404).json({ error: 'producto no encontrado' });
    res.status(200).json(updated);
  });

  app.delete('/api/products/:id', (req, res) => {
    const removed = db.remove(req.params.id);
    if (!removed) return res.status(404).json({ error: 'producto no encontrado' });
    res.status(204).send();
  });

  return app;
}

if (require.main === module) {
  const app = createApp();
  const PORT = process.env.PORT || 3000;
  if (STARTUP_DELAY_SECONDS > 0) {
    console.log(`STARTUP_DELAY_SECONDS=${STARTUP_DELAY_SECONDS}: /health responderá 503 durante los primeros ${STARTUP_DELAY_SECONDS}s`);
  }
  if (API_KEY) {
    console.log('API_KEY configurada desde variable de entorno (Secret de Kubernetes)');
  }
  app.listen(PORT, () => {
    console.log('Servidor escuchando en puerto ' + PORT + ' (version=' + APP_VERSION + ', color=' + APP_COLOR + ')');
  });
}

module.exports = { createApp };
