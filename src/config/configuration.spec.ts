import { appConfig, databaseConfig } from './configuration';

const production = {
  NODE_ENV: 'production',
  DB_PASSWORD: 'test-only',
  JWT_SECRET: 'unit-test-secret-with-32-characters',
  CORS_ORIGINS: 'https://vintern.example.invalid/',
};

describe('deployment configuration', () => {
  it('defaults to verified TLS in production and accepts a canonical HTTPS origin', () => {
    const config = appConfig(production);
    expect(config.db).toMatchObject({ encrypt: true, trustServerCertificate: false });
    expect(config.corsOrigins).toEqual(['https://vintern.example.invalid']);
  });

  it.each([
    { DB_ENCRYPT: 'false' },
    { DB_TRUST_SERVER_CERTIFICATE: 'true' },
    { DB_ENCRYPT: 'TRUE' },
  ])('rejects insecure or ambiguous production SQL options %p', (override) => {
    expect(() => databaseConfig({ ...production, ...override })).toThrow('CONFIG ERROR:');
  });

  it.each(['', '*', 'http://localhost:3001', 'https://vintern.example.invalid/apply'])(
    'rejects an invalid production allowlist entry: %s',
    (corsOrigins) => {
      expect(() => appConfig({ ...production, CORS_ORIGINS: corsOrigins })).toThrow('CORS_ORIGINS');
    },
  );

  it('retains local SQL defaults', () => {
    expect(databaseConfig({ NODE_ENV: 'test' })).toMatchObject({ encrypt: false, trustServerCertificate: true });
  });
});
