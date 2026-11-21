export interface TaxiMotionProfile {
  lengthM: number;
  acceleration: number;
  braking: number;
  peakSpeed: number;
  accelerationSeconds: number;
  cruiseSeconds: number;
  durationSeconds: number;
}

/** Straight-line rest-to-rest profile; exact piecewise kinematics sampled at fixed ticks. */
export function createTaxiMotionProfile(
  lengthM: number,
  speed: number,
  acceleration: number,
  braking: number,
): TaxiMotionProfile {
  if (
    ![lengthM, speed, acceleration, braking].every(
      (value) => Number.isFinite(value) && value > 0,
    )
  )
    throw new RangeError('Taxi profile inputs must be finite and positive');
  const peakSpeed = Math.min(
    speed,
    Math.sqrt((2 * lengthM) / (1 / acceleration + 1 / braking)),
  );
  const accelerationSeconds = peakSpeed / acceleration;
  const cruiseSeconds = Math.max(
    0,
    (lengthM -
      peakSpeed ** 2 / (2 * acceleration) -
      peakSpeed ** 2 / (2 * braking)) /
      peakSpeed,
  );
  return {
    lengthM,
    acceleration,
    braking,
    peakSpeed,
    accelerationSeconds,
    cruiseSeconds,
    durationSeconds: accelerationSeconds + cruiseSeconds + peakSpeed / braking,
  };
}

export function sampleTaxiMotion(
  profile: TaxiMotionProfile,
  seconds: number,
): { distanceM: number; speedMps: number } {
  if (!Number.isFinite(seconds) || seconds < 0)
    throw new RangeError('Invalid motion time');
  if (seconds >= profile.durationSeconds)
    return { distanceM: profile.lengthM, speedMps: 0 };
  if (seconds < profile.accelerationSeconds)
    return {
      distanceM: 0.5 * profile.acceleration * seconds ** 2,
      speedMps: profile.acceleration * seconds,
    };
  const accelerationDistance =
    profile.peakSpeed ** 2 / (2 * profile.acceleration);
  if (seconds < profile.accelerationSeconds + profile.cruiseSeconds)
    return {
      distanceM:
        accelerationDistance +
        profile.peakSpeed * (seconds - profile.accelerationSeconds),
      speedMps: profile.peakSpeed,
    };
  const remainingSeconds = profile.durationSeconds - seconds;
  return {
    distanceM: profile.lengthM - 0.5 * profile.braking * remainingSeconds ** 2,
    speedMps: profile.braking * remainingSeconds,
  };
}
