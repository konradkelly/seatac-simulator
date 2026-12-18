import { useFrame, useThree } from '@react-three/fiber';
import type { CSSProperties, RefObject } from 'react';
import { PerspectiveCamera, Vector3 } from 'three';
import type {
  AircraftInstance,
  AircraftPose,
  EnuPointM,
} from '../../../src/contracts.js';
import { toScene } from './coordinates.js';
import { colorOf, isHolding, shortStatus } from './presentation.js';
import type { RosterEntry } from './presentation.js';

export interface PlaceLabel {
  id: string;
  text: string;
  position: EnuPointM;
}
type Elements = RefObject<Map<string, HTMLElement>>;

const tagWidthPx = 132,
  tagHeightPx = 40,
  stemPx = 14;
/** Lifts a tag above the fuselage and tail when the camera is close. */
const tagClearanceM = 11,
  maxClearancePx = 110;
/** Place names only help once the surface is large enough to read. */
const placeLabelRangeM = 2600;
/** Place names this close to the window edge would sit under the header. */
const placeMarginPx = { x: 48, top: 112 };

/** Keeps DOM labels over their subjects, using the same poses as the meshes. */
export function LabelProjector({
  aircraft,
  places,
  poses,
  elements,
}: {
  aircraft: readonly AircraftInstance[];
  places: readonly PlaceLabel[];
  poses: RefObject<ReadonlyMap<string, AircraftPose>>;
  elements: Elements;
}) {
  const { camera, size } = useThree();
  useFrame(() => {
    camera.updateMatrixWorld();
    const point = new Vector3();
    const pixelsPerRadian =
      camera instanceof PerspectiveCamera
        ? size.height / (2 * Math.tan((camera.fov * Math.PI) / 360))
        : 0;
    /** Screen position, or undefined when behind the camera or off screen. */
    const project = (position: EnuPointM) => {
      point.set(...toScene(position));
      const rangeM = camera.position.distanceTo(point);
      point.project(camera);
      if (point.z > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1)
        return undefined;
      return {
        x: ((point.x + 1) / 2) * size.width,
        y: ((1 - point.y) / 2) * size.height,
        rangeM,
      };
    };
    const show = (
      key: string,
      at: { x: number; y: number } | undefined,
      stem?: number,
    ) => {
      const element = elements.current.get(key);
      if (!element) return;
      element.style.visibility = at ? 'visible' : 'hidden';
      if (!at) return;
      element.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -100%)`;
      if (stem !== undefined) element.style.setProperty('--stem', `${stem}px`);
    };
    for (const place of places) {
      const at = project(place.position);
      const readable =
        at &&
        at.rangeM <= placeLabelRangeM &&
        at.y > placeMarginPx.top &&
        at.x > placeMarginPx.x &&
        at.x < size.width - placeMarginPx.x;
      show(`place:${place.id}`, readable ? at : undefined);
    }
    const placed: { x: number; top: number }[] = [];
    for (const item of aircraft) {
      const at = project(
        poses.current.get(item.id)?.position ?? item.pose.position,
      );
      let stem = stemPx;
      if (at) {
        stem += Math.min(
          maxClearancePx,
          (tagClearanceM * pixelsPerRadian) / at.rangeM,
        );
        // Lengthen the stem until this tag clears every tag already placed.
        const overlaps = () =>
          placed.some(
            (other) =>
              Math.abs(other.x - at.x) < tagWidthPx &&
              Math.abs(other.top - (at.y - stem)) < tagHeightPx,
          );
        while (overlaps() && stem < 400) stem += tagHeightPx / 2;
        placed.push({ x: at.x, top: at.y - stem });
      }
      show(`aircraft:${item.id}`, at, stem);
    }
  });
  return null;
}

export function SceneLabels({
  aircraft,
  places,
  roster,
  selected,
  select,
  elements,
}: {
  aircraft: readonly AircraftInstance[];
  places: readonly PlaceLabel[];
  roster: readonly RosterEntry[];
  selected: string;
  select: (id: string) => void;
  elements: Elements;
}) {
  const track = (key: string) => (element: HTMLElement | null) => {
    if (element) elements.current.set(key, element);
    else elements.current.delete(key);
  };
  return (
    <div className="scene-labels">
      {places.map((place) => (
        <span
          key={place.id}
          ref={track(`place:${place.id}`)}
          className="place-label"
        >
          {place.text}
        </span>
      ))}
      {aircraft.map((item) => (
        <button
          key={item.id}
          ref={track(`aircraft:${item.id}`)}
          className={`aircraft-tag ${item.id === selected ? 'selected' : ''}`}
          style={{ '--aircraft': colorOf(roster, item.id) } as CSSProperties}
          onClick={() => select(item.id)}
          aria-label={`Inspect ${item.callsign}`}
        >
          <span className="tag-box">
            <strong>{item.callsign}</strong>
            <small className={isHolding(item) ? 'holding' : ''}>
              {shortStatus(item)}
            </small>
          </span>
          <i aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
