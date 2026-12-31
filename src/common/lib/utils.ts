import { HeadersDto } from 'src/common/dto/headers.dto';
import { languageIndexSuffix } from 'src/common/locales';

// Function to construct Elasticsearch index name
export function getIndexName(headers: HeadersDto, index: string): string {
  const language = languageIndexSuffix(headers['accept-language'] ?? 'en');
  return `${headers['x-tenant-id']}-${index}_${language}`;
}
