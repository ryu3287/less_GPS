'use client'

import { useEffect, useMemo, useState } from 'react'
import MapView from '@/components/MapView'
import { useFinishedSensorLogs, useMapPhotoVisibility } from '@/components/SensorRecorderProvider'
import { buildGpsOnlyPath, getOrderedPhotos } from '@/lib/travel'
import { Photo, SensorLog } from '@/types'

export default function GpsRoutePage() {
  const [photos, setPhotos] = useState<Photo[]>([])
  const [storedSensorLogs, setStoredSensorLogs] = useState<SensorLog[]>([])
  const finishedSensorLogs = useFinishedSensorLogs()
  const { gpsRoutePhotoIds } = useMapPhotoVisibility()

  useEffect(() => {
    let cancelled = false
    Promise.all([
      fetch('/api/photos').then(async (response) => {
        if (!response.ok) throw new Error('写真の取得に失敗しました')
        return response.json()
      }),
      fetch('/api/sensor-logs').then(async (response) => {
        if (!response.ok) throw new Error('GPSログの取得に失敗しました')
        return response.json()
      }),
    ])
      .then(([photoData, logData]) => {
        if (cancelled) return
        setPhotos(photoData.photos || [])
        setStoredSensorLogs(logData.logs || [])
      })
      .catch((error) => console.error('Failed to fetch GPS route data:', error))
    return () => { cancelled = true }
  }, [])

  const selectedPhotos = useMemo(() => {
    if (gpsRoutePhotoIds === null) return photos
    const selectedIds = new Set(gpsRoutePhotoIds)
    return photos.filter((photo) => selectedIds.has(photo.id))
  }, [photos, gpsRoutePhotoIds])

  const routePoints = useMemo(() => {
    const uniqueLogs = new Map<string, SensorLog>()
    for (const log of [...storedSensorLogs, ...finishedSensorLogs]) {
      uniqueLogs.set(`${log.session_id}:${log.timestamp}`, log)
    }
    const gpsLogs = [...uniqueLogs.values()]
    if (gpsRoutePhotoIds !== null) {
      const orderedPhotos = getOrderedPhotos(selectedPhotos)
      if (orderedPhotos.length < 2 || orderedPhotos.some((photo) => !photo.taken_at)) return buildGpsOnlyPath(selectedPhotos)

      const photoTimes = orderedPhotos.map((photo) => new Date(photo.taken_at!).getTime())
      if (photoTimes.some((time) => !Number.isFinite(time))) return buildGpsOnlyPath(selectedPhotos)
      const from = Math.min(...photoTimes)
      const to = Math.max(...photoTimes)
      return buildGpsOnlyPath(
        selectedPhotos,
        gpsLogs.filter((log) => {
          const time = new Date(log.timestamp).getTime()
          return Number.isFinite(time) && time >= from && time <= to
        }),
      )
    }
    return buildGpsOnlyPath(selectedPhotos, gpsLogs)
  }, [selectedPhotos, storedSensorLogs, finishedSensorLogs, gpsRoutePhotoIds])

  return (
    <div className="relative h-[calc(100dvh-56px)] min-h-[480px] overflow-hidden bg-stone-100">
      <MapView
        photos={[]}
        selectedPhoto={null}
        routePoints={routePoints}
        onSelectPhoto={() => {}}
      />
    </div>
  )
}
