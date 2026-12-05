/**
 * Firebase Realtime Database Cloud IoT Service for WaterWise 2.0.
 * Enables serverless, cloud-synchronized telemetry, bidirectional pump controls,
 * and persistent history/events across mobile, desktop, and ESP32.
 */
import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app'
import {
  getDatabase,
  ref,
  onValue,
  set,
  push,
  query,
  limitToLast,
  serverTimestamp,
  Database,
  Unsubscribe,
} from 'firebase/database'
import { Esp32Telemetry } from './esp32SerialService'
import { HistoryPoint, PlantEvent, PlantProfile } from '../types/plant'

// Load environment variables supplied by Vite
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

// ESP32 writes telemetry every ~1s; older than this means the device is offline
export const TELEMETRY_STALE_MS = 15000

type TelemetryListener = (telemetry: Esp32Telemetry) => void
type CloudStatusListener = (connected: boolean, error?: string) => void
type HistoryListener = (history: HistoryPoint[]) => void
type EventsListener = (events: PlantEvent[]) => void
type ProfileListener = (profile: PlantProfile | null) => void

class FirebaseCloudService {
  private app: FirebaseApp | null = null
  private db: Database | null = null
  private _isConfigured: boolean = false
  private _isConnected: boolean = false
  private telemetryListeners: Set<TelemetryListener> = new Set()
  private statusListeners: Set<CloudStatusListener> = new Set()
  private historyListeners: Set<HistoryListener> = new Set()
  private eventsListeners: Set<EventsListener> = new Set()
  private profileListeners: Set<ProfileListener> = new Set()
  private unsubs: Unsubscribe[] = []
  private lastHistoryLoggedMs: number = 0
  private serverTimeOffsetMs: number = 0

  constructor() {
    this.initFirebase()
  }

  private initFirebase() {
    const hasRequiredConfig = Boolean(
      firebaseConfig.apiKey &&
      firebaseConfig.databaseURL &&
      !firebaseConfig.apiKey.includes('YOUR_') &&
      !firebaseConfig.databaseURL.includes('YOUR_')
    )

    this._isConfigured = hasRequiredConfig

    if (!hasRequiredConfig) {
      console.error('❌ [WaterWise Cloud] Missing Firebase credentials in frontend/.env')
      return
    }

    try {
      this.app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp()
      this.db = getDatabase(this.app)
      console.log('☁️ [WaterWise Cloud] Firebase initialized successfully.')
      this.attachRealtimeListeners()
    } catch (err: any) {
      console.error('❌ [WaterWise Cloud] Firebase initialization error:', err)
      this._isConfigured = false
    }
  }

  public isConfigured(): boolean {
    return this._isConfigured
  }

  public isConnected(): boolean {
    return this._isConnected
  }

  private attachRealtimeListeners() {
    if (!this.db) return

    // 1. Connection state monitoring (.info/connected)
    const connectedRef = ref(this.db, '.info/connected')
    this.unsubs.push(
      onValue(
        connectedRef,
        (snapshot) => {
          const connected = Boolean(snapshot.val())
          this._isConnected = connected
          this.statusListeners.forEach((listener) => listener(connected))
        },
        (error) => {
          this.statusListeners.forEach((listener) => listener(false, error.message))
        }
      )
    )

    // Local clock vs Firebase server clock, used to judge telemetry age
    this.unsubs.push(
      onValue(ref(this.db, '.info/serverTimeOffset'), (snapshot) => {
        this.serverTimeOffsetMs = Number(snapshot.val() ?? 0)
      })
    )

    // 2. Real-time telemetry subscription from ESP32
    const telemetryRef = ref(this.db, 'waterwise/telemetry')
    this.unsubs.push(
      onValue(telemetryRef, (snapshot) => {
        const val = snapshot.val()
        if (val) {
          // The last snapshot stays in the DB after the ESP32 goes offline. Ignore it when old,
          // otherwise the dashboard shows a frozen "pump ON" forever.
          const updatedAt = Number(val.updatedAt ?? 0)
          if (updatedAt > 0) {
            const ageMs = Date.now() + this.serverTimeOffsetMs - updatedAt
            if (ageMs > TELEMETRY_STALE_MS) return
          }
          const telemetry: Esp32Telemetry = {
            soil: Number(val.soil ?? 0),
            soil_raw: Number(val.soil_raw ?? 0),
            has_soil: val.has_soil ?? Number(val.soil ?? 0) > 0,
            temp: Number(val.temp ?? -1),
            hum: Number(val.hum ?? -1),
            dht_ok: Boolean(val.dht_ok),
            light: Number(val.light ?? 0),
            tank: Number(val.tank ?? 0),
            tank_raw: Number(val.tank_raw ?? 0),
            has_water: val.has_water ?? Number(val.tank ?? 0) > 0,
            pump: Boolean(val.pump),
            auto_w: val.auto_w ?? true,
            threshold: Number(val.threshold ?? 30),
            rem_time: Number(val.rem_time ?? 0),
            cooldown: Number(val.cooldown ?? 0),
            bypass_tank: Boolean(val.bypass_tank),
            auto_lock: Boolean(val.auto_lock),
            updatedAt: updatedAt || undefined,
          }
          this.telemetryListeners.forEach((l) => l(telemetry))
        }
      })
    )

    // 3. Real-time rolling history from Firebase
    const historyQuery = query(ref(this.db, 'waterwise/history'), limitToLast(30))
    this.unsubs.push(
      onValue(historyQuery, (snapshot) => {
        const val = snapshot.val()
        if (!val) {
          this.historyListeners.forEach((l) => l([]))
          return
        }
        const points: HistoryPoint[] = Object.values(val).map((item: any) => ({
          time: String(item.time ?? ''),
          moisture: Number(item.moisture ?? 0),
          temperature: Number(item.temperature ?? -1),
          humidity: Number(item.humidity ?? -1),
          light: Number(item.light ?? 0),
          healthScore: Number(item.healthScore ?? 0),
        }))
        this.historyListeners.forEach((l) => l(points))
      })
    )

    // 4. Real-time events & audit trail from Firebase
    const eventsQuery = query(ref(this.db, 'waterwise/events'), limitToLast(50))
    this.unsubs.push(
      onValue(eventsQuery, (snapshot) => {
        const val = snapshot.val()
        if (!val) {
          this.eventsListeners.forEach((l) => l([]))
          return
        }
        const items: PlantEvent[] = Object.values(val)
          .map((item: any) => ({
            id: String(item.id ?? `evt-${item.timestamp ?? Math.random()}`),
            timestamp: String(item.timestamp ?? new Date().toISOString()),
            type: item.type ?? 'system',
            title: String(item.title ?? 'System Event'),
            description: String(item.description ?? ''),
            severity: item.severity ?? 'info',
          }))
          .reverse()
        this.eventsListeners.forEach((l) => l(items))
      })
    )

    // 5. Persisted plant profile from Firebase
    const profileRef = ref(this.db, 'waterwise/profile')
    this.unsubs.push(
      onValue(profileRef, (snapshot) => {
        const val = snapshot.val()
        this.profileListeners.forEach((l) => l(val ? (val as PlantProfile) : null))
      })
    )
  }

  public onTelemetry(listener: TelemetryListener): () => void {
    this.telemetryListeners.add(listener)
    return () => this.telemetryListeners.delete(listener)
  }

  public onCloudStatus(listener: CloudStatusListener): () => void {
    this.statusListeners.add(listener)
    listener(this._isConnected)
    return () => this.statusListeners.delete(listener)
  }

  public onHistory(listener: HistoryListener): () => void {
    this.historyListeners.add(listener)
    return () => this.historyListeners.delete(listener)
  }

  public onEvents(listener: EventsListener): () => void {
    this.eventsListeners.add(listener)
    return () => this.eventsListeners.delete(listener)
  }

  public onProfile(listener: ProfileListener): () => void {
    this.profileListeners.add(listener)
    return () => this.profileListeners.delete(listener)
  }

  // ==========================================
  // CLOUD COMMANDS (Browser/Mobile -> ESP32)
  // ==========================================

  public async startWatering(durationSeconds: number = 5, force: boolean = false): Promise<void> {
    if (!this.db) return
    const commandRef = ref(this.db, 'waterwise/commands')
    await set(commandRef, {
      cmd: 'PUMP_ON',
      duration: durationSeconds,
      force,
      ack: false,
      timestamp: Date.now(),
    })
  }

  public async stopWatering(): Promise<void> {
    if (!this.db) return
    const commandRef = ref(this.db, 'waterwise/commands')
    await set(commandRef, {
      cmd: 'PUMP_OFF',
      ack: false,
      timestamp: Date.now(),
    })
  }

  public async setAutoWatering(enabled: boolean): Promise<void> {
    if (!this.db) return
    const commandRef = ref(this.db, 'waterwise/commands')
    await set(commandRef, {
      cmd: 'AUTO',
      enabled: enabled,
      ack: false,
      timestamp: Date.now(),
    })
  }

  public async setThreshold(threshold: number): Promise<void> {
    if (!this.db) return
    const commandRef = ref(this.db, 'waterwise/commands')
    await set(commandRef, {
      cmd: 'THRESHOLD',
      value: threshold,
      ack: false,
      timestamp: Date.now(),
    })
  }

  // The ESP32 polls a single command slot, so related settings go in ONE write.
  // Two back-to-back set() calls would overwrite each other before the device reads them.
  public async sendSettings(settings: { auto?: boolean; threshold?: number }): Promise<void> {
    if (!this.db) return
    await set(ref(this.db, 'waterwise/commands'), {
      cmd: 'SETTINGS',
      ...settings,
      ack: false,
      timestamp: Date.now(),
    })
  }

  public async setBypassTank(bypass: boolean): Promise<void> {
    if (!this.db) return
    const commandRef = ref(this.db, 'waterwise/commands')
    await set(commandRef, {
      cmd: 'BYPASS_TANK',
      value: bypass,
      ack: false,
      timestamp: Date.now(),
    })
  }

  // ==========================================
  // CLOUD DATA PERSISTENCE & HISTORY
  // ==========================================

  public async publishTelemetry(telemetry: Esp32Telemetry): Promise<void> {
    if (!this.db) return
    try {
      const telemetryRef = ref(this.db, 'waterwise/telemetry')
      await set(telemetryRef, {
        ...telemetry,
        device_status: 'online',
        updatedAt: serverTimestamp(),
      })
    } catch (err) {
      console.warn('Could not publish telemetry to Firebase:', err)
    }
  }

  public async logHistoryPoint(point: HistoryPoint): Promise<void> {
    if (!this.db) return
    const now = Date.now()
    if (now - this.lastHistoryLoggedMs < 15000) return
    this.lastHistoryLoggedMs = now

    try {
      const historyRef = ref(this.db, 'waterwise/history')
      await push(historyRef, {
        ...point,
        createdAt: serverTimestamp(),
      })
    } catch (err) {
      console.warn('Could not push history to Firebase:', err)
    }
  }

  public async logEvent(event: PlantEvent): Promise<void> {
    if (!this.db) return
    try {
      const eventsRef = ref(this.db, 'waterwise/events')
      await push(eventsRef, {
        ...event,
        serverTime: serverTimestamp(),
      })
    } catch (err) {
      console.warn('Could not push event to Firebase:', err)
    }
  }

  public async syncProfile(profile: PlantProfile): Promise<void> {
    if (!this.db) return
    try {
      const profileRef = ref(this.db, 'waterwise/profile')
      await set(profileRef, profile)
    } catch (err) {
      console.warn('Could not sync profile to Firebase:', err)
    }
  }
}

export const firebaseCloudService = new FirebaseCloudService()
