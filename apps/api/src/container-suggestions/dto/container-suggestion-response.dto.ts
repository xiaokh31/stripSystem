import type { ContainerMatchSource } from '../../common/container-search';

export class ContainerSuggestionItemDto {
  containerId!: string;
  containerNo!: string;
  /**
   * WEB-OPS-10, containers page endpoint only (absent on the inventory
   * endpoint): which fields matched, the matched raw FBA values (distinct,
   * ascending, at most 3) and how many distinct FBA values matched.
   */
  matchedBy?: ContainerMatchSource[];
  matchedFbaShipmentIds?: string[];
  matchedFbaShipmentCount?: number;
}

export class ContainerSuggestionListResponseDto {
  items!: ContainerSuggestionItemDto[];
}
