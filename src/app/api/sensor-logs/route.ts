import { NextRequest, NextResponse } from 'next/server'
import { requireDb } from '@/lib/db'

export const dynamic = 'force-dynamic'
const MAX_LOGS_PER_REQUEST = 500

export async function GET(request: NextRequest) {
  try {
    const db = requireDb()
    const { searchParams } = new URL(request.url)
    const session_id = searchParams.get('session_id')
    const fromValue = searchParams.get('from')
    const toValue = searchParams.get('to')
    const from = fromValue ? new Date(fromValue) : null
    const to = toValue ? new Date(toValue) : null

    if ((fromValue && (!from || !Number.isFinite(from.getTime()))) ||
      (toValue && (!to || !Number.isFinite(to.getTime())))) {
      return NextResponse.json({ error: 'Invalid time range' }, { status: 400 })
    }

    const rows = session_id
      ? await db`
          SELECT *
          FROM sensor_logs
          WHERE session_id = ${session_id}
          ORDER BY timestamp ASC
        `
      : from && to
        ? await db`
            SELECT *
            FROM sensor_logs
            WHERE timestamp >= ${from.toISOString()}::timestamptz
              AND timestamp <= ${to.toISOString()}::timestamptz
            ORDER BY timestamp ASC
          `
      : await db`
          SELECT *
          FROM sensor_logs
          ORDER BY timestamp ASC
        `

    return NextResponse.json({ logs: rows || [] })
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const db = requireDb()
    const body = await request.json()
    const { logs } = body

    if (!logs || !Array.isArray(logs) || logs.length === 0) {
      return NextResponse.json({ error: 'No logs provided' }, { status: 400 })
    }
    if (logs.length > MAX_LOGS_PER_REQUEST) {
      return NextResponse.json(
        { error: `A maximum of ${MAX_LOGS_PER_REQUEST} logs can be saved per request` },
        { status: 413 },
      )
    }

    const inserted = await db`
      WITH incoming AS (
        SELECT *
        FROM jsonb_to_recordset(${JSON.stringify(logs)}::jsonb) AS log(
          session_id text,
          timestamp timestamptz,
          accel_x double precision,
          accel_y double precision,
          accel_z double precision,
          gyro_x double precision,
          gyro_y double precision,
          gyro_z double precision,
          pressure double precision,
          altitude double precision,
          latitude double precision,
          longitude double precision,
          gps_accuracy double precision,
          label text
        )
      )
      INSERT INTO sensor_logs (
        session_id,
        timestamp,
        accel_x,
        accel_y,
        accel_z,
        gyro_x,
        gyro_y,
        gyro_z,
        pressure,
        altitude,
        latitude,
        longitude,
        gps_accuracy,
        label
      )
      SELECT
        incoming.session_id,
        incoming.timestamp,
        incoming.accel_x,
        incoming.accel_y,
        incoming.accel_z,
        incoming.gyro_x,
        incoming.gyro_y,
        incoming.gyro_z,
        incoming.pressure,
        incoming.altitude,
        incoming.latitude,
        incoming.longitude,
        incoming.gps_accuracy,
        incoming.label
      FROM incoming
      WHERE NOT EXISTS (
        SELECT 1
        FROM sensor_logs existing
        WHERE existing.session_id = incoming.session_id
          AND existing.timestamp = incoming.timestamp
      )
      RETURNING id
    `

    return NextResponse.json({ success: true, count: inserted.length })
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const db = requireDb()
    const { searchParams } = new URL(request.url)
    const session_id = searchParams.get('session_id')

    if (!session_id) {
      return NextResponse.json({ error: 'session_id required' }, { status: 400 })
    }

    await db`
      DELETE FROM sensor_logs
      WHERE session_id = ${session_id}
    `

    return NextResponse.json({ success: true })
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 })
  }
}
