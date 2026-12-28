import { ValidatedByRoutePipe } from '../../../common/pipes/global-validation.pipe';
import { SearchResourcesBodyDto } from '../../../search/dto/search-body.dto';

@ValidatedByRoutePipe()
export class V2SearchRequestBodyDto extends SearchResourcesBodyDto {}
