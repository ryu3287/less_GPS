import { Photo, SensorLog } from '@/types'

export interface TravelPathPoint {
  lat: number
  lng: number
  photoId?: string
  timestamp?: string
}

export function getOrderedPhotos(photos: Photo[]): Photo[] {
  return [...photos]
    .filter((photo) => photo.latitude !== null && photo.longitude !== null)
    .sort((a, b) => {
      const aTime = a.taken_at ? new Date(a.taken_at).getTime() : 0
      const bTime = b.taken_at ? new Date(b.taken_at).getTime() : 0
      return aTime - bTime
    })
}

export function buildGpsOnlyPath(
  photos: Photo[],
  gpsLogs: Pick<SensorLog, 'latitude' | 'longitude' | 'timestamp'>[] = [],
): TravelPathPoint[] {
  const photoPoints = getOrderedPhotos(photos).map((photo) => ({
    lat: photo.latitude as number,
    lng: photo.longitude as number,
    photoId: photo.id,
    timestamp: photo.taken_at ?? undefined,
  }))
  const gpsLogPoints = gpsLogs.flatMap((log) => {
    if (
      log.latitude === null || log.longitude === null ||
      !Number.isFinite(log.latitude) || !Number.isFinite(log.longitude) ||
      !Number.isFinite(new Date(log.timestamp).getTime())
    ) return []
    return [{ lat: log.latitude, lng: log.longitude, timestamp: log.timestamp }]
  })
  const points = [...photoPoints, ...gpsLogPoints]
  const timestampValue = (timestamp?: string) => {
    if (!timestamp) return Number.NEGATIVE_INFINITY
    const time = new Date(timestamp).getTime()
    return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY
  }
  return points.sort((a, b) => timestampValue(a.timestamp) - timestampValue(b.timestamp))
}

function estimateSensorSegment(start: TravelPathPoint, end: TravelPathPoint, logs: SensorLog[]): TravelPathPoint[] {
  const direct = [start, end].map((photo) => ({
    lat: photo.lat,
    lng: photo.lng,
    photoId: photo.photoId,
    timestamp: photo.timestamp,
  }))
  const startTime = start.timestamp ? new Date(start.timestamp).getTime() : NaN
  const endTime = end.timestamp ? new Date(end.timestamp).getTime() : NaN
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) return direct

  const logsInRange = logs
    .filter((log) => log.label === '歩行中')
    .map((log) => ({ ...log, time: new Date(log.timestamp).getTime() }))
    .filter((log) => log.time >= startTime && log.time <= endTime)
  const samples = [...logsInRange.reduce((sessions, log) => {
    const session = sessions.get(log.session_id) ?? []
    session.push(log)
    sessions.set(log.session_id, session)
    return sessions
  }, new Map<string, typeof logsInRange>()).values()]
    .sort((a, b) => b.length - a.length)[0]
    ?.sort((a, b) => a.time - b.time)
    .filter((log) => log.accel_x !== null && log.accel_y !== null && log.accel_z !== null)
    ?? []
  if (samples.length < 5) return direct

  let yaw = 0
  const readings = samples.map((sample, index) => {
    if (index > 0) {
      const previous = samples[index - 1]
      const elapsed = Math.min((sample.time - previous.time) / 1000, 1)
      const rotationRate = previous.gyro_x ?? sample.gyro_x
      if (rotationRate !== null) yaw += rotationRate * elapsed * Math.PI / 180
    }
    const magnitude = Math.hypot(sample.accel_x!, sample.accel_y!, sample.accel_z!)
    return { time: sample.time, movement: Math.abs(magnitude - 9.81), yaw }
  })

  const steps: typeof readings = []
  for (let index = 1; index < readings.length - 1; index += 1) {
    const reading = readings[index]
    if (reading.movement < 0.9 || reading.movement < readings[index - 1].movement || reading.movement <= readings[index + 1].movement) continue
    const previousStep = steps[steps.length - 1]
    if (previousStep && reading.time - previousStep.time < 350) {
      if (reading.movement > previousStep.movement) steps[steps.length - 1] = reading
    } else {
      steps.push(reading)
    }
  }
  if (steps.length < 3) return direct

  const middleLatitude = (start.lat + end.lat) / 2
  const metersPerLatitudeDegree = 111320
  const metersPerLongitudeDegree = metersPerLatitudeDegree * Math.cos(middleLatitude * Math.PI / 180)
  const targetEast = (end.lng - start.lng) * metersPerLongitudeDegree
  const targetNorth = (end.lat - start.lat) * metersPerLatitudeDegree
  const targetDistance = Math.hypot(targetEast, targetNorth)
  if (targetDistance < 1 || metersPerLongitudeDegree < 1) return direct

  const stepLength = 0.7
  const relativePath = steps.map((step, index) => {
    const east = stepLength * Math.cos(step.yaw)
    const north = stepLength * Math.sin(step.yaw)
    return { east, north }
  })
  let predictedEast = 0
  let predictedNorth = 0
  for (const point of relativePath) {
    predictedEast += point.east
    predictedNorth += point.north
  }
  const predictedDistance = Math.hypot(predictedEast, predictedNorth)
  if (predictedDistance < targetDistance * 0.15) return direct

  const rotation = Math.atan2(targetNorth, targetEast) - Math.atan2(predictedNorth, predictedEast)
  const scale = targetDistance / predictedDistance
  let east = 0
  let north = 0
  const points: TravelPathPoint[] = [direct[0]]

  for (const point of relativePath) {
    const rotatedEast = point.east * Math.cos(rotation) - point.north * Math.sin(rotation)
    const rotatedNorth = point.east * Math.sin(rotation) + point.north * Math.cos(rotation)
    east += rotatedEast * scale
    north += rotatedNorth * scale
    points.push({
      lat: start.lat + north / metersPerLatitudeDegree,
      lng: start.lng + east / metersPerLongitudeDegree,
      timestamp: steps[points.length - 1]?.time
        ? new Date(steps[points.length - 1].time).toISOString()
        : undefined,
    })
  }

  points[points.length - 1] = direct[1]
  return points
}

export function buildTravelPath(photos: Photo[], sensorLogs: SensorLog[] = []): TravelPathPoint[] {
  const ordered = getOrderedPhotos(photos)
  if (ordered.length === 0) return []

  if (ordered.length === 1) {
    const photo = ordered[0]
    return [{ lat: photo.latitude as number, lng: photo.longitude as number, photoId: photo.id, timestamp: photo.taken_at ?? undefined }]
  }

  return ordered.slice(1).flatMap((photo, index) => {
    const startPhoto = ordered[index]
    const startTime = startPhoto.taken_at ? new Date(startPhoto.taken_at).getTime() : NaN
    const endTime = photo.taken_at ? new Date(photo.taken_at).getTime() : NaN
    const logsInRange = sensorLogs.filter((log) => {
      const time = new Date(log.timestamp).getTime()
      return Number.isFinite(time) && time >= startTime && time <= endTime
    })
    const walkingLogs = logsInRange.filter((log) => log.label === '歩行中')
    const sessionCandidates = walkingLogs.length > 0
      ? walkingLogs
      : logsInRange.filter((log) => Number.isFinite(log.latitude) && Number.isFinite(log.longitude))
    const sessionCounts = new Map<string, number>()
    for (const log of sessionCandidates) {
      sessionCounts.set(log.session_id, (sessionCounts.get(log.session_id) ?? 0) + 1)
    }
    const sessionId = [...sessionCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    const sessionLogs = logsInRange.filter((log) => log.session_id === sessionId)
    const anchors: TravelPathPoint[] = [
      {
        lat: startPhoto.latitude as number,
        lng: startPhoto.longitude as number,
        photoId: startPhoto.id,
        timestamp: startPhoto.taken_at ?? undefined,
      },
      ...sessionLogs
        .filter((log) => Number.isFinite(log.latitude) && Number.isFinite(log.longitude))
        .map((log) => ({
          lat: log.latitude as number,
          lng: log.longitude as number,
          timestamp: log.timestamp,
        })),
      {
        lat: photo.latitude as number,
        lng: photo.longitude as number,
        photoId: photo.id,
        timestamp: photo.taken_at ?? undefined,
      },
    ].sort((a, b) => new Date(a.timestamp ?? 0).getTime() - new Date(b.timestamp ?? 0).getTime())
    const segment = anchors.slice(1).flatMap((anchor, anchorIndex) => {
      const legLogs = sessionLogs.filter((log) => {
        const time = new Date(log.timestamp).getTime()
        const from = new Date(anchors[anchorIndex].timestamp ?? 0).getTime()
        const to = new Date(anchor.timestamp ?? 0).getTime()
        return time >= from && time <= to
      })
      const leg = estimateSensorSegment(anchors[anchorIndex], anchor, legLogs)
      return anchorIndex === 0 ? leg : leg.slice(1)
    })
    return index === 0 ? segment : segment.slice(1)
  })
}

export function summarizeTravelMode(photos: Photo[]) {
  const ordered = getOrderedPhotos(photos)
  if (ordered.length === 0) return '未記録'

  const first = ordered[0]
  const last = ordered[ordered.length - 1]
  const durationMs = first.taken_at && last.taken_at
    ? new Date(last.taken_at).getTime() - new Date(first.taken_at).getTime()
    : 0

  return {
    anchorCount: ordered.length,
    durationMinutes: Math.max(1, Math.round(durationMs / 60000)),
    firstShotAt: first.taken_at ?? null,
    lastShotAt: last.taken_at ?? null,
  }
}
