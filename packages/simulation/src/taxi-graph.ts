import type {
  AircraftType,
  ConflictZone,
  EnuPointM,
  TaxiEdge,
  TaxiNode,
} from '../../../src/contracts.js';
import { compareIds } from './resources.js';

export function distance(a: EnuPointM, b: EnuPointM): number {
  return Math.hypot(b.eastM - a.eastM, b.northM - a.northM, b.upM - a.upM);
}

/** Dated real-world import validation remains separate; this validates synthetic graph structure. */
export class TaxiGraph {
  readonly nodes: ReadonlyMap<string, TaxiNode>;
  private readonly edges: readonly TaxiEdge[];

  constructor(
    nodes: readonly TaxiNode[],
    edges: readonly TaxiEdge[],
    zones: readonly ConflictZone[],
  ) {
    const nodeMap = new Map<string, TaxiNode>();
    for (const node of nodes) {
      if (
        !node.id ||
        nodeMap.has(node.id) ||
        ![node.position.eastM, node.position.northM, node.position.upM].every(
          Number.isFinite,
        )
      )
        throw new Error('Invalid or duplicate taxi node');
      nodeMap.set(node.id, structuredClone(node));
    }
    const zoneIds = new Set(zones.map((zone) => zone.id));
    const edgeIds = new Set<string>();
    for (const edge of edges) {
      const from = nodeMap.get(edge.fromNodeId);
      const to = nodeMap.get(edge.toNodeId);
      if (!edge.id || edgeIds.has(edge.id) || !from || !to || from.id === to.id)
        throw new Error('Invalid edge ID or endpoints');
      edgeIds.add(edge.id);
      if (
        !Number.isFinite(edge.lengthM) ||
        edge.lengthM <= 0 ||
        !Number.isFinite(edge.maxGroundSpeedMps) ||
        edge.maxGroundSpeedMps <= 0 ||
        (edge.maxWingspanM !== undefined &&
          (!Number.isFinite(edge.maxWingspanM) || edge.maxWingspanM <= 0)) ||
        (edge.minTurnRadiusM !== undefined &&
          (!Number.isFinite(edge.minTurnRadiusM) || edge.minTurnRadiusM <= 0))
      )
        throw new Error('Invalid edge dimensions or speed');
      if (
        edge.centerline.length < 2 ||
        edge.centerline.some(
          (point) =>
            ![point.eastM, point.northM, point.upM].every(Number.isFinite),
        )
      )
        throw new Error('Invalid centerline');
      let length = 0;
      for (let i = 1; i < edge.centerline.length; i++)
        length += distance(edge.centerline[i - 1]!, edge.centerline[i]!);
      if (
        Math.abs(length - edge.lengthM) > 1e-3 ||
        distance(edge.centerline[0]!, from.position) > 1e-6 ||
        distance(edge.centerline.at(-1)!, to.position) > 1e-6
      )
        throw new Error('Edge length or endpoint geometry mismatch');
      if (
        new Set(edge.conflictZoneIds).size !== edge.conflictZoneIds.length ||
        edge.conflictZoneIds.some((id) => !zoneIds.has(id))
      )
        throw new Error('Invalid edge conflict zone references');
    }
    this.nodes = nodeMap;
    this.edges = structuredClone([...edges]).sort((a, b) =>
      compareIds(a.id, b.id),
    );
  }

  /** Dijkstra using travel time and stable ID ties. Filters disabled/undersized edges. */
  findRoute(
    from: string,
    to: string,
    type: AircraftType,
  ): TaxiEdge[] | undefined {
    if (!this.nodes.has(from) || !this.nodes.has(to))
      throw new Error('Unknown route endpoint');
    const costs = new Map<string, number>([[from, 0]]);
    const previous = new Map<string, TaxiEdge>();
    const visited = new Set<string>();
    while (true) {
      const next = [...costs.keys()]
        .filter((id) => !visited.has(id))
        .sort((a, b) => costs.get(a)! - costs.get(b)! || compareIds(a, b))[0];
      if (next === undefined) return undefined;
      if (next === to) break;
      visited.add(next);
      for (const edge of this.edges) {
        if (
          edge.fromNodeId !== next ||
          !edge.enabled ||
          visited.has(edge.toNodeId) ||
          (edge.maxWingspanM !== undefined &&
            edge.maxWingspanM < type.wingspanM) ||
          (edge.minTurnRadiusM !== undefined &&
            edge.minTurnRadiusM < type.minGroundTurnRadiusM)
        )
          continue;
        const cost =
          costs.get(next)! +
          edge.lengthM /
            Math.min(type.taxiSpeedLimitMps, edge.maxGroundSpeedMps);
        if (cost < (costs.get(edge.toNodeId) ?? Infinity)) {
          costs.set(edge.toNodeId, cost);
          previous.set(edge.toNodeId, edge);
        }
      }
    }
    const route: TaxiEdge[] = [];
    for (let cursor = to; cursor !== from;) {
      const edge = previous.get(cursor)!;
      route.unshift(edge);
      cursor = edge.fromNodeId;
    }
    return structuredClone(route);
  }
}
