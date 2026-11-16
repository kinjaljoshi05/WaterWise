/**
 * Firebase Realtime Database Cloud IoT Service for WaterWise 2.0.
 * Enables serverless, cloud-synchronized telemetry, bidirectional pump controls,
 * and persistent history across mobile, desktop, and ESP32.
 */
import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app'
import {
  getDatabase,
  ref,
  onValue,
  set,
  push,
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

type TelemetryListener = (telemetry: Esp32Telemetry) => void
type CloudStatusListener = (connected: boolean, error?: string) => void

class FirebaseCloudService {
  private app: FirebaseApp | null = null
  private db: Database | null = null
  private _isConfigured: boolean = false
  private _isConnected: boolean = false
  private telemetryListeners: Set<TelemetryListener> = new Set()
  private statusListeners: Set<CloudStatusListener> = new Set()
  private unsubTelemetry: Unsubscribe | null = null
  private unsubConnected: Unsubscribe | null = null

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
      console.info(
        '🌱 [WaterWise Cloud] Firebase credentials not configured in .env. Operating in local hardware/simulation mode.'
      )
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
    this.unsubConnected = onValue(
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

    // 2. Real-time telemetry subscription from ESP32
    const telemetryRef = ref(this.db, 'waterwise/telemetry')
    this.unsubTelemetry = onValue(telemetryRef, (snapshot) => {
      const val = snapshot.val()
      if (val) {
        const telemetry: Esp32Telemetry = {
          soil: Number(val.soil ?? 0),
          soil_raw: Number(val.soil_raw ?? 0),
          has_soil: val.has_soil ?? (Number(val.soil ?? 0) > 0),
          temp: Number(val.temp ?? -1),
          hum: Number(val.hum ?? -1),
          dht_ok: Boolean(val.dht_ok),
          light: Number(val.light ?? 0),
          tank: Number(val.tank ?? 0),
          tank_raw: Number(val.tank_raw ?? 0),
          has_water: val.has_water ?? (Number(val.tank ?? 0) > 0),
          pump: Boolean(val.pump),
          auto_w: val.auto_w ?? true,
          threshold: Number(val.threshold ?? 30),
          rem_time: Number(val.rem_time ?? 0),
          cooldown: Number(val.cooldown ?? 0),
          bypass_tank: Boolean(val.bypass_tank),
        }
        this.telemetryListeners.forEach((l) => l(telemetry))
      }
    })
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

  // ==========================================
  // CLOUD COMMANDS (Browser/Mobile -> ESP32)
  // ==========================================

  public async startWatering(durationSeconds: number = 5): Promise<void> {
    if (!this.db) return
    const commandRef = ref(this.db, 'waterwise/commands')
    await set(commandRef, {
      cmd: 'PUMP_ON',
      duration: durationSeconds,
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

  public async logHistoryPoint(point: HistoryPoint): Promise<void> {
    if (!this.db) return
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
