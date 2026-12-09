import { config } from './config.js';
import { buildApi } from './api.js';
import { providers, runAll, startScheduler } from './collector.js';

const enabled = providers.filter((p) => p.enabled()).map((p) => p.label);

if (process.argv.includes('--once')) {
  // Útil para probar tokens: npm run collect-once
  await runAll();
  console.log('Listo.');
  process.exit(0);
}

if (!config.apiToken && !config.demo) {
  console.warn('⚠️  API_TOKEN no está definido: la API queda abierta. Defínelo antes de exponer el servidor.');
}
console.log(`Proveedores activos: ${enabled.join(', ') || 'ninguno (revisa tu .env)'}`);

const app = await buildApi();
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`Monitor escuchando en http://localhost:${config.port}`);
startScheduler();
