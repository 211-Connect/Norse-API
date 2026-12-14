import { PipelineStage } from 'mongoose';

// `_sync` is write-side bookkeeping on resources, organizations and services.
// Aggregations bypass the Mongoose schema, so each read path drops it here.
export const EXCLUDE_WRITER_SYNC_STAGE: PipelineStage.Unset = {
  $unset: '_sync',
};
