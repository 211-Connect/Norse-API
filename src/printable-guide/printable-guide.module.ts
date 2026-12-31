import { Module } from '@nestjs/common';
import { RegionServiceModule } from 'src/region/internal/region.module';
import { ResourceModule } from 'src/resource/resource.module';
import { V2SearchModule } from 'src/v2/search/v2-search.module';
import { PrintableGuidePublicController } from './printable-guide-public.controller';
import { PrintableGuideService } from './printable-guide.service';

@Module({
  imports: [V2SearchModule, ResourceModule, RegionServiceModule],
  controllers: [PrintableGuidePublicController],
  providers: [PrintableGuideService],
})
export class PrintableGuideModule {}
