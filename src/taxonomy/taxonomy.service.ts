import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { TaxonomySearchQueryDto } from './dto/search-query.dto';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { TaxonomyTermsQueryDto } from './dto/taxonomy-terms-query.dto';
import {
  TaxonomyDocument,
  TaxonomySearchResponse,
} from './dto/taxonomy-response.dto';
import { getIndexName } from 'src/common/lib/utils';
import { TaxonomyResponseDto } from './dto/taxonomy-response.dto';
import { SearchHit } from '@elastic/elasticsearch/lib/api/types';
import { MetricsService } from 'src/metrics/metrics.service';
import { hashCacheKey } from 'src/common/lib/hash-cache-key';
import {
  scoreThenUnique,
  shardPreference,
} from 'src/common/elasticsearch/shard-preference';

const isTaxonomyCode = new RegExp(
  /^[a-zA-Z]{1,2}(-\d{1,4}(\.\d{1,4}){0,3})?$/i,
);

@Injectable()
export class TaxonomyService {
  private readonly logger: Logger;

  constructor(
    private readonly elasticsearchService: ElasticsearchService,
    private readonly metrics: MetricsService,
  ) {
    this.logger = new Logger(TaxonomyService.name);
  }

  private async searchTaxonomiesInElastic(options: {
    headers: HeadersDto;
    query: TaxonomySearchQueryDto;
  }): Promise<TaxonomySearchResponse> {
    try {
      const q = options.query;
      const { headers } = options;
      const skip = (q.page - 1) * 10;

      this.logger.debug(`searchTaxonomies, q=${JSON.stringify(q, null, 2)}`);

      if (!q.query && !q.code) {
        throw { message: 'Query or code is required' };
      }

      const isCode = q.query
        ? isTaxonomyCode.test(q.query)
        : q.code
          ? true
          : false;

      const queryBuilder: any = {
        index: getIndexName(headers, 'taxonomies_v2'),
        from: skip,
        size: 10,
        query: {
          bool: {
            filter: [],
          },
        },
        aggs: {},
      };

      const searchQuery =
        (!isCode && q.query) || (isCode && q.query)
          ? q.query
          : q.code
            ? q.code
            : '';
      const fields = isCode
        ? ['code', 'code._2gram', 'code._3gram']
        : ['name', 'name._2gram', 'name._3gram'];

      queryBuilder.query = {
        bool: {
          must: {
            multi_match: {
              query: searchQuery,
              type: 'bool_prefix',
              fields: fields,
            },
          },
          filter: [],
          should: [
            { term: { type: 'taxonomy' } },
            { bool: { must_not: { exists: { field: 'type' } } } },
          ],
          minimum_should_match: 1,
        },
      };
      queryBuilder.preference = shardPreference(
        'taxonomies',
        hashCacheKey({ index: queryBuilder.index, searchQuery, isCode }),
      );
      // `id` is mapped unindexed text, so `code.raw` is the only sortable key.
      // Dagster dedupes codes across ingest chunks but not within one, so a
      // tie on both is possible; the preference keeps even that one stable.
      queryBuilder.sort = scoreThenUnique('code.raw');

      this.logger.verbose(
        `queryBuilder = ${JSON.stringify(queryBuilder, null, 2)}`,
      );

      const data = await this.metrics.observeDownstream(
        'elasticsearch',
        'taxonomy_search',
        () => this.elasticsearchService.search<TaxonomyDocument>(queryBuilder),
      );

      return data;
    } catch (err) {
      throw new BadRequestException(err.message);
    }
  }

  async searchTaxonomies(options: {
    headers: HeadersDto;
    query: TaxonomySearchQueryDto;
  }): Promise<TaxonomyResponseDto> {
    const data = await this.searchTaxonomiesInElastic(options);

    const response: TaxonomyResponseDto = {
      total:
        typeof data.hits.total === 'number'
          ? data.hits.total
          : data.hits.total.value,
      page: options.query.page,
      items: data.hits.hits.map(
        (hit: SearchHit<{ id: string; code: string; name: string }>) => ({
          id: hit._source.id,
          code: hit._source.code,
          name: hit._source.name,
        }),
      ),
    };

    return response;
  }

  async namesOfCodes(headers: HeadersDto, codes: string[]): Promise<string[]> {
    const data = await this.metrics.observeDownstream(
      'elasticsearch',
      'taxonomy_names_by_codes',
      () =>
        this.elasticsearchService.search<TaxonomyDocument>({
          index: getIndexName(headers, 'taxonomies_v2'),
          size: codes.length,
          _source: ['name'],
          query: {
            bool: {
              should: codes.map((value) => ({
                term: { 'code.raw': { value, case_insensitive: true } },
              })),
              minimum_should_match: 1,
            },
          },
        }),
    );
    return data.hits.hits.flatMap((hit) => hit._source?.name ?? []);
  }

  async getTaxonomyTermsForCodes(options: {
    headers: HeadersDto;
    query: TaxonomyTermsQueryDto;
  }): Promise<TaxonomySearchResponse> {
    const q = options.query;
    const { headers } = options;

    const queryBuilder: any = {
      index: getIndexName(headers, 'taxonomies_v2'),
      query: {
        terms: {
          'code.raw': q?.terms ?? [],
        },
      },
    };

    this.logger.debug(
      `Fetching taxonomy term for codes. queryBuilder: ${JSON.stringify(queryBuilder, null, 2)}`,
    );

    let data;
    try {
      data = await this.metrics.observeDownstream(
        'elasticsearch',
        'taxonomy_terms_by_codes',
        () => this.elasticsearchService.search<TaxonomyDocument>(queryBuilder),
      );
      this.logger.debug(
        `Data for code=${q?.terms}, data=${JSON.stringify(data, null, 2)}`,
      );
    } catch (err) {
      this.logger.error(err);

      data = {};
    }

    return data;
  }
}
