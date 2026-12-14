export const RECORD_ENV = 'RECORD_V1_SNAPSHOT';

export const shouldRecordFixture = (env: NodeJS.ProcessEnv = process.env) => {
  if (env[RECORD_ENV] !== '1') return false;
  if (env.CI) throw new Error(`${RECORD_ENV} cannot record when CI is set`);
  return true;
};
