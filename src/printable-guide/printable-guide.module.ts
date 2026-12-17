import { Module } from '@nestjs/common';
import { RegionServiceModule } from 'src/region/internal/region.module';
import { ResourceModule } from 'src/resource/resource.module';
import { SearchModule } from 'src/search/search.module';
import { PrintableGuidePublicController } from './printable-guide-public.controller';
import { PrintableGuideService } from './printable-guide.service';

@Module({
  imports: [SearchModule, ResourceModule, RegionServiceModule],
  controllers: [PrintableGuidePublicController],
  providers: [PrintableGuideService],
})
export class PrintableGuideModule {}
