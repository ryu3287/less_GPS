'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'

export interface SensorEntry {
  session_id: string
  timestamp: string
  accel_x: number | null
  accel_y: number | null
  accel_z: number | null
  gyro_x: number | null
  gyro_y: number | null
  gyro_z: number | null
  pressure: number | null
  altitude: number | null
  latitude: number | null
  longitude: number | null
  gps_accuracy: number | null
  label: string
}

interface SensorRecorderContextValue {
  isRecording: boolean
  isUploadingLogs: boolean
  pendingUploadCount: number
  uploadError: string | null
  label: string
  setLabel: (label: string) => void
  logs: SensorEntry[]
  sessionId: string
  accel: { x: number; y: number; z: number } | null
  gyro: { x: number; y: number; z: number } | null
  pressure: number | null
  altitude: number | null
  gpsStatus: string | null
  error: string | null
  flushLogs: () => Promise<{ sent: number; error: string | null }>
  startRecording: () => Promise<void>
  stopRecording: () => void
  clearLogs: () => void
}

const SensorRecorderContext = createContext<SensorRecorderContextValue | null>(null)
const FinishedSensorLogsContext = createContext<SensorEntry[]>([])
const SENSOR_LOG_BATCH_SIZE = 250
const SENSOR_LOG_RETRY_INTERVAL_MS = 60 * 1000
const MapPhotoVisibilityContext = createContext<{
  hiddenPhotoIds: Set<string>
  isMapVisibilityReady: boolean
  togglePhotoVisibility: (photoId: string) => void
  setPhotoVisibility: (photoIds: string[], visible: boolean) => void
  gpsRoutePhotoIds: string[] | null
  setGpsRoutePhotoIds: (photoIds: string[]) => void
} | null>(null)

export function SensorRecorderProvider({ children }: { children: ReactNode }) {
  const [isRecording, setIsRecording] = useState(false)
  const [isUploadingLogs, setIsUploadingLogs] = useState(false)
  const [pendingUploadCount, setPendingUploadCount] = useState(0)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [label, setLabelState] = useState('歩行中')
  const [logs, setLogs] = useState<SensorEntry[]>([])
  const [sessionId] = useState(() => `session_${Date.now()}`)
  const [accel, setAccel] = useState<{ x: number; y: number; z: number } | null>(null)
  const [gyro, setGyro] = useState<{ x: number; y: number; z: number } | null>(null)
  const [pressure, setPressure] = useState<number | null>(null)
  const [altitude, setAltitude] = useState<number | null>(null)
  const [gpsStatus, setGpsStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [finishedLogs, setFinishedLogs] = useState<SensorEntry[]>([])
  const [hiddenPhotoIds, setHiddenPhotoIds] = useState<Set<string>>(() => new Set())
  const [isMapVisibilityReady, setIsMapVisibilityReady] = useState(false)
  const [gpsRoutePhotoIds, setGpsRoutePhotoIdsState] = useState<string[] | null>(null)

  const accelRef = useRef<{ x: number; y: number; z: number } | null>(null)
  const gyroRef = useRef<{ x: number; y: number; z: number } | null>(null)
  const pressureRef = useRef<number | null>(null)
  const altitudeRef = useRef<number | null>(null)
  const logsRef = useRef<SensorEntry[]>([])
  const labelRef = useRef(label)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const gpsIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const uploadRetryIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const isRecordingRef = useRef(false)
  const pendingLogsRef = useRef<SensorEntry[]>([])
  const isUploadingLogsRef = useRef(false)
  const pressureSensorRef = useRef<{ stop?: () => void } | null>(null)

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem('less-gps:hidden-photo-ids')
      if (saved) {
        const ids: unknown = JSON.parse(saved)
        if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) {
          setHiddenPhotoIds(new Set(ids))
        }
      }
    } catch (storageError) {
      console.warn('Could not restore hidden map photos:', storageError)
    } finally {
      setIsMapVisibilityReady(true)
    }
  }, [])

  useEffect(() => {
    if (!isMapVisibilityReady) return
    try {
      sessionStorage.setItem('less-gps:hidden-photo-ids', JSON.stringify([...hiddenPhotoIds]))
    } catch (storageError) {
      console.warn('Could not save hidden map photos:', storageError)
    }
  }, [hiddenPhotoIds, isMapVisibilityReady])

  useEffect(() => {
    labelRef.current = label
  }, [label])

  const flushLogs = useCallback(async () => {
    if (isUploadingLogsRef.current || pendingLogsRef.current.length === 0) {
      return { sent: 0, error: null }
    }

    isUploadingLogsRef.current = true
    setIsUploadingLogs(true)
    setUploadError(null)
    let sent = 0

    try {
      while (pendingLogsRef.current.length > 0) {
        const batch = pendingLogsRef.current.slice(0, SENSOR_LOG_BATCH_SIZE)
        const response = await fetch('/api/sensor-logs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ logs: batch }),
        })
        const data = await response.json()
        if (!response.ok || !data.success) {
          throw new Error(data.error || `HTTP ${response.status}`)
        }

        pendingLogsRef.current.splice(0, batch.length)
        setPendingUploadCount(pendingLogsRef.current.length)
        sent += data.count
      }

      return { sent, error: null }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setUploadError(message)
      return { sent, error: message }
    } finally {
      isUploadingLogsRef.current = false
      setIsUploadingLogs(false)
    }
  }, [])

  const queueLogForUpload = useCallback((log: SensorEntry) => {
    pendingLogsRef.current.push(log)
    setPendingUploadCount(pendingLogsRef.current.length)
    if (pendingLogsRef.current.length === SENSOR_LOG_BATCH_SIZE) {
      void flushLogs()
    }
  }, [flushLogs])

  const handleMotion = useCallback((event: DeviceMotionEvent) => {
    if (event.accelerationIncludingGravity) {
      const value = {
        x: event.accelerationIncludingGravity.x ?? 0,
        y: event.accelerationIncludingGravity.y ?? 0,
        z: event.accelerationIncludingGravity.z ?? 0,
      }
      accelRef.current = value
      setAccel(value)
    }
    if (event.rotationRate) {
      const value = {
        x: event.rotationRate.alpha ?? 0,
        y: event.rotationRate.beta ?? 0,
        z: event.rotationRate.gamma ?? 0,
      }
      gyroRef.current = value
      setGyro(value)
    }
  }, [])

  const startPressureSensor = useCallback(() => {
    try {
      // @ts-expect-error Sensor API
      const PressureSensor = window.AbsolutePressureSensor || window.PressureSensor
      if (!PressureSensor) return
      const sensor = new PressureSensor({ frequency: 0.5 })
      sensor.addEventListener('reading', () => {
        pressureRef.current = sensor.pressure
        setPressure(sensor.pressure)
      })
      sensor.start()
      pressureSensorRef.current = sensor
    } catch {
      // 非対応端末は無視
    }
  }, [])

  const requestGpsFix = useCallback(() => {
    if (!navigator.geolocation) {
      setGpsStatus('このブラウザではGPSを利用できません。')
      return
    }

    setGpsStatus('GPS位置を取得しています...')
    navigator.geolocation.getCurrentPosition(
      ({ coords, timestamp }) => {
        if (!isRecordingRef.current) return
        const anchor: SensorEntry = {
          session_id: sessionId,
          timestamp: new Date(timestamp).toISOString(),
          accel_x: null,
          accel_y: null,
          accel_z: null,
          gyro_x: null,
          gyro_y: null,
          gyro_z: null,
          pressure: null,
          altitude: coords.altitude !== null && Number.isFinite(coords.altitude) ? coords.altitude : null,
          latitude: coords.latitude,
          longitude: coords.longitude,
          gps_accuracy: coords.accuracy,
          label: labelRef.current,
        }
        const next = [...logsRef.current, anchor].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
        logsRef.current = next
        setLogs(next)
        queueLogForUpload(anchor)
        if (anchor.altitude !== null) {
          altitudeRef.current = anchor.altitude
          setAltitude(anchor.altitude)
        }
        setGpsStatus(`GPS取得済み（精度 約${Math.round(coords.accuracy)}m）`)
      },
      (gpsError) => {
        if (isRecordingRef.current) setGpsStatus(`GPSを取得できませんでした: ${gpsError.message}`)
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    )
  }, [queueLogForUpload, sessionId])

  const togglePhotoVisibility = useCallback((photoId: string) => {
    setHiddenPhotoIds((previous) => {
      const next = new Set(previous)
      if (next.has(photoId)) next.delete(photoId)
      else next.add(photoId)
      return next
    })
  }, [])
  const setPhotoVisibility = useCallback((photoIds: string[], visible: boolean) => {
    setHiddenPhotoIds((previous) => {
      const next = new Set(previous)
      for (const photoId of photoIds) {
        if (visible) next.delete(photoId)
        else next.add(photoId)
      }
      return next
    })
  }, [])
  const setGpsRoutePhotoIds = useCallback((photoIds: string[]) => {
    setGpsRoutePhotoIdsState((previous) => {
      if (previous?.length === photoIds.length && previous.every((id, index) => id === photoIds[index])) {
        return previous
      }
      return photoIds
    })
  }, [])
  const mapPhotoVisibility = useMemo(() => ({
    hiddenPhotoIds,
    isMapVisibilityReady,
    togglePhotoVisibility,
    setPhotoVisibility,
    gpsRoutePhotoIds,
    setGpsRoutePhotoIds,
  }), [
    hiddenPhotoIds,
    isMapVisibilityReady,
    setPhotoVisibility,
    togglePhotoVisibility,
    gpsRoutePhotoIds,
    setGpsRoutePhotoIds,
  ])

  const startRecording = useCallback(async () => {
    setError(null)
    if (typeof DeviceMotionEvent !== 'undefined' &&
      // @ts-expect-error iOS専用
      typeof DeviceMotionEvent.requestPermission === 'function') {
      try {
        // @ts-expect-error iOS専用
        const permission = await DeviceMotionEvent.requestPermission()
        if (permission !== 'granted') {
          setError('センサーの使用が許可されませんでした。設定から位置情報・モーションを許可してください。')
          return
        }
      } catch {
        setError('センサーの許可リクエストに失敗しました。')
        return
      }
    }

    window.addEventListener('devicemotion', handleMotion)
    startPressureSensor()
    isRecordingRef.current = true
    if (pendingLogsRef.current.length > 0) void flushLogs()
    uploadRetryIntervalRef.current = setInterval(() => {
      void flushLogs()
    }, SENSOR_LOG_RETRY_INTERVAL_MS)
    requestGpsFix()
    gpsIntervalRef.current = setInterval(requestGpsFix, 5 * 60 * 1000)
    setIsRecording(true)
    intervalRef.current = setInterval(() => {
      const log: SensorEntry = {
        session_id: sessionId,
        timestamp: new Date().toISOString(),
        accel_x: accelRef.current?.x ?? null,
        accel_y: accelRef.current?.y ?? null,
        accel_z: accelRef.current?.z ?? null,
        gyro_x: gyroRef.current?.x ?? null,
        gyro_y: gyroRef.current?.y ?? null,
        gyro_z: gyroRef.current?.z ?? null,
        pressure: pressureRef.current,
        altitude: pressureRef.current
          ? 44330 * (1 - Math.pow(pressureRef.current / 1013.25, 1 / 5.255))
          : altitudeRef.current,
        latitude: null,
        longitude: null,
        gps_accuracy: null,
        label: labelRef.current,
      }
      const next = [...logsRef.current, log]
      logsRef.current = next
      setLogs(next)
      queueLogForUpload(log)
    }, 400)
  }, [flushLogs, handleMotion, queueLogForUpload, requestGpsFix, sessionId, startPressureSensor])

  const stopRecording = useCallback(() => {
    isRecordingRef.current = false
    window.removeEventListener('devicemotion', handleMotion)
    if (intervalRef.current) clearInterval(intervalRef.current)
    intervalRef.current = null
    if (gpsIntervalRef.current) clearInterval(gpsIntervalRef.current)
    gpsIntervalRef.current = null
    if (uploadRetryIntervalRef.current) clearInterval(uploadRetryIntervalRef.current)
    uploadRetryIntervalRef.current = null
    pressureSensorRef.current?.stop?.()
    pressureSensorRef.current = null
    setFinishedLogs(logsRef.current)
    setIsRecording(false)
    void flushLogs()
  }, [flushLogs, handleMotion])

  useEffect(() => () => {
    isRecordingRef.current = false
    window.removeEventListener('devicemotion', handleMotion)
    if (intervalRef.current) clearInterval(intervalRef.current)
    if (gpsIntervalRef.current) clearInterval(gpsIntervalRef.current)
    if (uploadRetryIntervalRef.current) clearInterval(uploadRetryIntervalRef.current)
    pressureSensorRef.current?.stop?.()
    void flushLogs()
  }, [flushLogs, handleMotion])

  const setLabel = (nextLabel: string) => {
    labelRef.current = nextLabel
    setLabelState(nextLabel)
  }

  const clearLogs = () => {
    logsRef.current = []
    setLogs([])
    setFinishedLogs([])
    pendingLogsRef.current = []
    setPendingUploadCount(0)
    setUploadError(null)
  }

  return (
    <MapPhotoVisibilityContext.Provider value={mapPhotoVisibility}>
      <FinishedSensorLogsContext.Provider value={isRecording ? logs : finishedLogs}>
        <SensorRecorderContext.Provider value={{
          isRecording,
          isUploadingLogs,
          pendingUploadCount,
          uploadError,
          label,
          setLabel,
          logs,
          sessionId,
          accel,
          gyro,
          pressure,
          altitude,
          gpsStatus,
          error,
          flushLogs,
          startRecording,
          stopRecording,
          clearLogs,
        }}>
          {children}
        </SensorRecorderContext.Provider>
      </FinishedSensorLogsContext.Provider>
    </MapPhotoVisibilityContext.Provider>
  )
}

export function useSensorRecorder() {
  const context = useContext(SensorRecorderContext)
  if (!context) throw new Error('useSensorRecorder must be used within SensorRecorderProvider')
  return context
}

export function useFinishedSensorLogs() {
  return useContext(FinishedSensorLogsContext)
}

export function useMapPhotoVisibility() {
  const context = useContext(MapPhotoVisibilityContext)
  if (!context) throw new Error('useMapPhotoVisibility must be used within SensorRecorderProvider')
  return context
}