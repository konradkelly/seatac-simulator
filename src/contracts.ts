/**
 * KSEA Simulator v0.3 domain contracts (design scaffold only).
 * Pure TypeScript: no Three.js / React / browser types.
 * No implementation or operationally certified aviation behavior is provided.
 */

export type Id = string;
export type SimulationTick = number; // integer, at configured fixed dt

/** x east, y north, z up relative to airport ENU origin; all meters. */
export interface EnuPointM {
  eastM: number;
  northM: number;
  upM: number;
}

export interface GeodeticPosition {
  latitudeDeg: number;
  longitudeDeg: number;
  altitudeMslM: number;
}

export interface Provenance {
  url: string;
  retrievedOn: string; // YYYY-MM-DD
  editionOrEffectiveDate?: string;
  license?: string;
}

export interface AirportManifest {
  airportCode: 'KSEA';
  datasetId: Id;
  datasetVersion: string;
  geometryStatus: 'SYNTHETIC' | 'PARTIALLY_VALIDATED' | 'VALIDATED';
  origin: GeodeticPosition;
  sources: Provenance[];
  cautions: string[];
}

export interface RunwayPhysical {
  id: Id; // one physical strip, reciprocal directions share this ID
  endpointA: EnuPointM;
  endpointB: EnuPointM;
  widthM: number;
  protectedZoneId: Id;
  directionIds: readonly [Id, Id];
}

export interface RunwayDirection {
  id: Id; // e.g. '16C', '34C'
  physicalRunwayId: Id;
  threshold: EnuPointM;
  headingTrueRad: number;
  departureEntryNodeIds: readonly Id[];
  exitNodeIds: readonly Id[];
}

export type TaxiNodeKind =
  | 'WAYPOINT'
  | 'INTERSECTION'
  | 'HOLD_POSITION'
  | 'RUNWAY_ENTRY'
  | 'RAMP_BOUNDARY'
  | 'STAND'
  | 'PUSHBACK_END';

export interface TaxiNode {
  id: Id;
  position: EnuPointM;
  kind: TaxiNodeKind;
  relatedRunwayId?: Id;
  relatedStandId?: Id;
}

export interface TaxiEdge {
  id: Id;
  fromNodeId: Id;
  toNodeId: Id;
  centerline: readonly EnuPointM[];
  /** Optional analytic arc; lengthM is arc length, not the sampled chord sum. */
  curve?: { kind: 'CIRCULAR_ARC'; center: EnuPointM; clockwise: boolean };
  lengthM: number;
  maxGroundSpeedMps: number;
  maxWingspanM?: number;
  minTurnRadiusM?: number;
  controlDomain: 'GROUND' | 'RAMP';
  conflictZoneIds: readonly Id[];
  enabled: boolean;
}

export interface Stand {
  id: Id;
  parkingPosition: EnuPointM;
  headingTrueRad: number;
  maxWingspanM: number;
  entryNodeId: Id;
  pushbackPathNodeIds: readonly Id[];
  clearanceZoneId: Id;
  terminalGateId?: Id; // boarding gate can differ from stand ID
}

export type ConflictZoneKind =
  | 'RUNWAY_PROTECTED'
  | 'RUNWAY_CROSSING'
  | 'TAXI_INTERSECTION'
  | 'TAXILANE'
  | 'STAND_CLEARANCE'
  | 'PUSHBACK_CORRIDOR'
  | 'APPROACH_FIX'
  | 'RUNWAY_EXIT_HOLD';

export interface ConflictZone {
  id: Id;
  kind: ConflictZoneKind;
  incompatibleWith: readonly Id[]; // extra zones to conflict with
  /** Referenced spatial shape stored in airport geometry dataset. */
  geometryId?: Id;
}

export interface AirportDataset {
  manifest: AirportManifest;
  physicalRunways: readonly RunwayPhysical[];
  runwayDirections: readonly RunwayDirection[];
  taxiNodes: readonly TaxiNode[];
  taxiEdges: readonly TaxiEdge[];
  stands: readonly Stand[];
  conflictZones: readonly ConflictZone[];
}

export interface AircraftType {
  typeId: Id;
  wingspanM: number;
  lengthM: number;
  minGroundTurnRadiusM: number;
  taxiSpeedLimitMps: number;
  maxTaxiAccelerationMps2: number;
  maxGroundBrakingMps2: number;
  /** Scenario approximation, required for curved taxi routes. */
  maxTaxiLateralAccelerationMps2?: number;
  modeledApproachSpeedMps: number;
  modeledLiftoffSpeedMps: number;
  modeledInitialClimbMps: number;
}

export type FlightPhase =
  | 'SPAWNING_INBOUND'
  | 'ARRIVAL_SEQUENCING'
  | 'APPROACH'
  | 'FINAL'
  | 'GO_AROUND'
  | 'FLARE'
  | 'ROLLOUT'
  | 'RUNWAY_EXIT'
  | 'TAXI_IN'
  | 'RAMP_IN'
  | 'AT_STAND'
  | 'TURNAROUND'
  | 'READY_FOR_PUSHBACK'
  | 'PUSHBACK'
  | 'RAMP_OUT'
  | 'TAXI_OUT'
  | 'HOLD_SHORT'
  | 'LINE_UP'
  | 'TAKEOFF_ROLL'
  | 'INITIAL_CLIMB'
  | 'EXITED';

export interface AircraftPose {
  position: EnuPointM;
  headingTrueRad: number;
  pitchRad: number;
  rollRad: number;
}

export type WaitReason =
  | 'NONE'
  | 'CLEARANCE_REQUIRED'
  | 'RUNWAY_SLOT'
  | 'RUNWAY_CROSSING'
  | 'TAXI_SEGMENT_BUSY'
  | 'STAND_UNAVAILABLE'
  | 'PUSHBACK_BLOCKED'
  | 'SERVICE_INCOMPLETE'
  | 'ROUTE_UNAVAILABLE';

export interface AircraftInstance {
  id: Id;
  callsign: string;
  aircraftTypeId: Id;
  pose: AircraftPose;
  groundSpeedMps: number;
  airSpeedMps: number;
  verticalSpeedMps: number;
  phase: FlightPhase;
  phaseSinceTick: SimulationTick;
  flightMode: 'AIR' | 'SURFACE' | 'PUSHBACK' | 'PARKED';
  assignedRunwayDirectionId?: Id;
  assignedStandId?: Id;
  activeRouteId?: Id;
  activeRouteCursor?: number;
  activeClearanceIds: Id[];
  activeReservationIds: Id[];
  waitReason: WaitReason;
  turnaroundTasks?: TurnaroundTaskState[];
  pushbackStatus?: 'WAITING' | 'ATTACHED' | 'DISCONNECTING' | 'COMPLETE';
}

/** Fictional service timing; all configured tasks are required for readiness. */
export interface TurnaroundTaskDefinition {
  id: Id;
  label: string;
  durationTicks: SimulationTick;
  dependsOn: readonly Id[];
}

export interface TurnaroundTaskState extends TurnaroundTaskDefinition {
  status: 'PENDING' | 'ACTIVE' | 'COMPLETED';
  startedTick?: SimulationTick;
  completedTick?: SimulationTick;
}

export type ClearanceAction =
  | 'TAXI'
  | 'RUNWAY_CROSS'
  | 'LINE_UP'
  | 'TAKEOFF'
  | 'LAND'
  | 'RAMP_MOVE'
  | 'PUSHBACK';

export interface Clearance {
  id: Id;
  aircraftId: Id;
  issuedBy: 'RUNWAY' | 'GROUND' | 'RAMP';
  action: ClearanceAction;
  resourceId: Id;
  /** Landing permission also binds the nominated direction of the physical runway. */
  runwayDirectionId?: Id;
  locationNodeId?: Id;
  issuedTick: SimulationTick;
  expiresTick: SimulationTick;
  status: 'ACTIVE' | 'REVOKED' | 'COMPLETED' | 'EXPIRED';
}

export interface Reservation {
  id: Id;
  aircraftId: Id;
  resourceId: Id;
  startsTick: SimulationTick;
  endsTick: SimulationTick;
  status: 'SCHEDULED' | 'ACTIVE' | 'RELEASED' | 'EXPIRED';
  requestId: Id;
  /** Movement claims retain protection beyond the estimated end until explicitly released. */
  releasePolicy?: 'EXPLICIT';
  /** Linked movement handoff; the prior retained bundle remains protected until cleared. */
  continuesRequestId?: Id;
}

export interface RoutePlan {
  id: Id;
  aircraftId: Id;
  edgeIds: readonly Id[];
  destinationNodeId: Id;
  createdTick: SimulationTick;
  validatedForAircraftTypeId: Id;
}

export type EngineCommand =
  | { kind: 'ASSIGN_RUNWAY'; aircraftId: Id; runwayDirectionId: Id }
  | { kind: 'ASSIGN_STAND'; aircraftId: Id; standId: Id }
  | { kind: 'REQUEST_TAXI_ROUTE'; aircraftId: Id; destinationNodeId: Id }
  | {
      kind: 'REQUEST_CLEARANCE';
      aircraftId: Id;
      action: ClearanceAction;
      resourceId: Id;
      locationNodeId?: Id;
    }
  | { kind: 'RELEASE_RESERVATION'; reservationId: Id }
  | { kind: 'START_TURNAROUND'; aircraftId: Id };

export interface ControllerRequest {
  id: Id;
  requestedTick: SimulationTick;
  aircraftId: Id;
  priority: number;
  command: EngineCommand;
}

export interface DomainEvent {
  id: Id;
  tick: SimulationTick;
  sequence: number;
  type: string;
  aircraftId?: Id;
  resourceId?: Id;
  reasonCode?: string;
  details?: Record<string, string | number | boolean | null>;
}

export interface WorldState {
  tick: SimulationTick;
  airportDatasetId: Id;
  scenarioId: Id;
  rngState: number;
  aircraft: Record<Id, AircraftInstance>;
  clearances: Record<Id, Clearance>;
  reservations: Record<Id, Reservation>;
  routes: Record<Id, RoutePlan>;
  events: DomainEvent[];
}

export interface WorldSnapshot {
  tick: SimulationTick;
  revision: number;
  aircraft: ReadonlyArray<
    Pick<
      AircraftInstance,
      | 'id'
      | 'callsign'
      | 'pose'
      | 'phase'
      | 'flightMode'
      | 'groundSpeedMps'
      | 'waitReason'
    >
  >;
  activeResourceReservations: ReadonlyArray<Reservation>;
  recentEvents: ReadonlyArray<DomainEvent>;
}
