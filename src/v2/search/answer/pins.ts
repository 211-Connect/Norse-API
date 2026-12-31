import {
  SearchPinDto,
  SearchPinsResponseDto,
} from '../../../search/dto/search-pins-response.dto';
import {
  isMarkedNotStorable,
  markNotStorable,
} from '../../../common/interceptors/cdn-cache-control.interceptor';
import {
  V2SearchPinDto,
  V2SearchPinsResponseDto,
} from '../dto/v2-search-response.dto';

const toV2Pin = ({
  coordinates: [lng, lat],
  ...rest
}: SearchPinDto): V2SearchPinDto => ({ ...rest, lat, lng });

export const toV2PinsResponse = (
  response: SearchPinsResponseDto,
): V2SearchPinsResponseDto => {
  const out = { ...response, pins: response.pins.map(toV2Pin) };
  return isMarkedNotStorable(response) ? markNotStorable(out) : out;
};
