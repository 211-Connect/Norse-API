import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import {
  CLARIFY_SCENARIOS,
  ClarifyScenario,
  NEED_CODE_MAX_LENGTH,
  PREDICTION_FAILURES,
  PredictionFailure,
  SEARCH_STEPS,
  SearchStep,
  SECONDS_TO_ANSWER_MAX,
  STEP_CODES_MAX,
} from '../analytics-event.constants';
import { BrowserEventWithPlaceDto } from './browser-event.dto';

const CODES_DESCRIPTION = `Need codes from GET /search/predict, in its order; at most ${STEP_CODES_MAX}.`;

/**
 * How a person went through v1 AI Classification in Norse's search dialog:
 * what never reaches the search API (table search_step_events). The steps come
 * before the search they lead to, so they link to it by flowId, which Norse
 * also sends with that search, not by searchId. Each step has its own class with
 * only the fields it may carry.
 */
export abstract class SearchStepEventDto extends BrowserEventWithPlaceDto {
  @ApiProperty({ enum: ['search_step'] })
  @Equals('search_step')
  event: 'search_step';

  @ApiProperty({ enum: SEARCH_STEPS })
  @IsIn(SEARCH_STEPS)
  step: SearchStep;

  @ApiProperty({
    format: 'uuid',
    description:
      'UUIDv7 Norse makes when a query is sent in the dialog: every step of that pass carries it, and so does the search it ends in (ISS-3176), so a step links to its search exactly.',
  })
  @IsUUID('7')
  flowId: string;

  @ApiPropertyOptional({
    format: 'uuid',
    type: String,
    nullable: true,
    description:
      'The search shown under the dialog, when the clarification came with a results page (a link with ai_options); else null.',
  })
  @IsOptional()
  @IsUUID('7')
  searchId?: string | null;
}

/** A step of the clarification, with the scenario that asked for it. */
export abstract class ClarifyStepEventDto extends SearchStepEventDto {
  @ApiProperty({ enum: CLARIFY_SCENARIOS })
  @IsIn(CLARIFY_SCENARIOS)
  scenario: ClarifyScenario;
}

/** The dialog shows the options to choose from. */
export class OptionsShownStepEventDto extends ClarifyStepEventDto {
  @ApiProperty({ enum: ['options_shown'] })
  @Equals('options_shown')
  step: 'options_shown';

  @ApiProperty({ type: [String], description: CODES_DESCRIPTION })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(STEP_CODES_MAX)
  @IsString({ each: true })
  @Length(1, NEED_CODE_MAX_LENGTH, { each: true })
  optionCodes: string[];

  @ApiProperty({
    type: [String],
    description: `The options shown already selected (pre_selected); at most ${STEP_CODES_MAX}.`,
  })
  @IsArray()
  @ArrayMaxSize(STEP_CODES_MAX)
  @IsString({ each: true })
  @Length(1, NEED_CODE_MAX_LENGTH, { each: true })
  preselectedCodes: string[];

  @ApiProperty({
    minimum: 1,
    description: 'How many options are visible before "show more".',
  })
  @IsInt()
  @Min(1)
  @Max(STEP_CODES_MAX)
  visibleOptions: number;
}

/** A step that leaves the options: how long the person spent on them. */
export abstract class AnsweredStepEventDto extends ClarifyStepEventDto {
  @ApiProperty({
    minimum: 0,
    description: 'Options toggled (on or off) since they were shown.',
  })
  @IsInt()
  @Min(0)
  @Max(32767)
  toggles: number;

  @ApiProperty({
    minimum: 0,
    maximum: SECONDS_TO_ANSWER_MAX,
    description: `Seconds from the options being shown to this step; at most ${SECONDS_TO_ANSWER_MAX} (a day).`,
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(SECONDS_TO_ANSWER_MAX)
  secondsToAnswer: number;
}

/** Skip (a text search follows) or the dialog closed without a choice (no search). */
export class LeftOptionsStepEventDto extends AnsweredStepEventDto {
  @ApiProperty({ enum: ['skipped', 'dismissed'] })
  @IsIn(['skipped', 'dismissed'])
  step: 'skipped' | 'dismissed';
}

/** Confirm with options selected; GET /search/re-rank and a search with those needs follow. */
export class ConfirmedStepEventDto extends AnsweredStepEventDto {
  @ApiProperty({ enum: ['confirmed'] })
  @Equals('confirmed')
  step: 'confirmed';

  @ApiProperty({ type: [String], description: 'The options selected.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(STEP_CODES_MAX)
  @IsString({ each: true })
  @Length(1, NEED_CODE_MAX_LENGTH, { each: true })
  selectedCodes: string[];
}

/** The query was edited while options were shown; the options are cleared. */
export class QueryEditedStepEventDto extends ClarifyStepEventDto {
  @ApiProperty({ enum: ['query_edited'] })
  @Equals('query_edited')
  step: 'query_edited';
}

/** GET /search/predict gave nothing; the dialog runs a text search. */
export class PredictionFailedStepEventDto extends SearchStepEventDto {
  @ApiProperty({ enum: ['prediction_failed'] })
  @Equals('prediction_failed')
  step: 'prediction_failed';

  @ApiProperty({ enum: PREDICTION_FAILURES })
  @IsIn(PREDICTION_FAILURES)
  failureReason: PredictionFailure;
}
