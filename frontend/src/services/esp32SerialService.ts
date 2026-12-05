/**
 * Web Serial API Service for ESP32 WaterWise 2.0 communication.
 * Enables zero-driver, direct USB serial communication between Chrome/Edge and the ESP32.
 */

export interface Esp32Telemetry {
  soil: number           // 0-100%
  soil_raw: number       // ADC raw (0-4095)
  has_soil?: boolean     // True when probe is in moist soil
  temp: number           // Celsius (-1 if invalid)
  hum: number            // Humidity (-1 if invalid)
  dht_ok: boolean        // Whether DHT11 is responding
  light: number          // LDR raw
  tank: number           // 0-100%
  tank_raw: number       // Water sensor ADC raw
  has_water?: boolean    // True when water detected in tank
  pump: boolean          // Pump ON/OFF state
  auto_w: boolean        // Auto watering enabled
  threshold: number      // Trigger threshold %
  rem_time: number       // Remaining watering seconds
  cooldown: number       // Remaining cooldown seconds
  bypass_tank: boolean   // Low tank lockout bypass
  auto_lock?: boolean    // Auto-watering locked out after repeated cycles without moisture recovery
  cloud?: boolean        // ESP32 is publishing to Firebase itself (serial only)
  updatedAt?: number     // Server timestamp of last cloud write (Firebase only)
}

type TelemetryListener = (telemetry: Esp32Telemetry) => void
type ConnectionListener = (connected: boolean, error?: string) => void

class Esp32SerialService {
  private port: any = null
  private reader: any = null
  private writer: any = null
  private isReading = false
  private readLoopDone: Promise<void> | null = null
  private telemetryListeners: Set<TelemetryListener> = new Set()
  private connectionListeners: Set<ConnectionListener> = new Set()
  private _isConnected = false

  public isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator
  }

  public isConnected(): boolean {
    return this._isConnected
  }

  public onTelemetry(listener: TelemetryListener): () => void {
    this.telemetryListeners.add(listener)
    return () => this.telemetryListeners.delete(listener)
  }

  public onConnectionChange(listener: ConnectionListener): () => void {
    this.connectionListeners.add(listener)
    return () => this.connectionListeners.delete(listener)
  }

  private notifyConnection(connected: boolean, error?: string) {
    this._isConnected = connected
    this.connectionListeners.forEach((l) => l(connected, error))
  }

  public async connect(): Promise<void> {
    if (!this.isSupported()) {
      throw new Error(
        'Web Serial API is not supported in this browser. Please use Google Chrome, Microsoft Edge, or Opera.'
      )
    }

    if (this._isConnected) return

    try {
      // Prompt user to select ESP32 USB port
      const serial = (navigator as any).serial
      this.port = await serial.requestPort()
      await this.port.open({ baudRate: 115200 })

      this.writer = this.port.writable.getWriter()
      this.notifyConnection(true)

      // Start reading loop in background; disconnect() awaits it before closing the port
      this.readLoopDone = this.readLoop()

      // Request immediate status
      await this.sendCommand({ cmd: 'STATUS' })
    } catch (err: any) {
      await this.releasePort()
      this.notifyConnection(false, err?.message || 'Connection failed')
      throw err
    }
  }

  // Release writer and close the port. Safe to call more than once.
  private async releasePort(): Promise<void> {
    try {
      if (this.writer) {
        this.writer.releaseLock()
        this.writer = null
      }
    } catch {
      this.writer = null
    }
    try {
      if (this.port) {
        await this.port.close()
      }
    } catch {
      // Port already closed or unplugged
    } finally {
      this.port = null
    }
  }

  private async readLoop() {
    this.isReading = true
    let buffer = ''

    try {
      while (this.port && this.port.readable && this.isReading) {
        const textDecoder = new TextDecoderStream()
        const readableStreamClosed = this.port.readable.pipeTo(textDecoder.writable)
        this.reader = textDecoder.readable.getReader()

        try {
          while (true) {
            const { value, done } = await this.reader.read()
            if (done) break
            if (value) {
              buffer += value
              const lines = buffer.split('\n')
              // Keep incomplete tail in buffer
              buffer = lines.pop() || ''

              for (const line of lines) {
                const trimmed = line.trim()
                if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
                  try {
                    const parsed = JSON.parse(trimmed) as Esp32Telemetry
                    if ('soil' in parsed && 'pump' in parsed) {
                      this.telemetryListeners.forEach((l) => l(parsed))
                    }
                  } catch {
                    // Ignore malformed partial lines
                  }
                }
              }
            }
          }
        } finally {
          this.reader.releaseLock()
          await readableStreamClosed.catch(() => {})
        }
      }
    } catch (error: any) {
      console.warn('Serial read loop ended:', error)
    } finally {
      const unexpected = this.isReading // false when disconnect() asked us to stop
      this.isReading = false
      this.reader = null
      if (unexpected) {
        // Cable unplugged / device reset: free the port so "Connect" works again
        await this.releasePort()
        this.notifyConnection(false, 'ESP32 USB link lost (cable unplugged or board reset).')
      }
    }
  }

  public async sendCommand(cmd: Record<string, any>): Promise<void> {
    if (!this.writer) return
    try {
      const line = JSON.stringify(cmd) + '\n'
      const encoder = new TextEncoder()
      await this.writer.write(encoder.encode(line))
    } catch (err) {
      console.error('Failed to send command to ESP32:', err)
    }
  }

  public async startWatering(durationSeconds: number = 5): Promise<void> {
    await this.sendCommand({ cmd: 'PUMP_ON', duration: durationSeconds })
  }

  public async stopWatering(): Promise<void> {
    await this.sendCommand({ cmd: 'PUMP_OFF' })
  }

  public async setAutoWatering(enabled: boolean): Promise<void> {
    await this.sendCommand({ cmd: 'AUTO', enabled })
  }

  public async setThreshold(value: number): Promise<void> {
    await this.sendCommand({ cmd: 'THRESHOLD', value })
  }

  public async setBypassTank(value: boolean): Promise<void> {
    await this.sendCommand({ cmd: 'BYPASS_TANK', value })
  }

  public async sendSettings(settings: { auto?: boolean; threshold?: number }): Promise<void> {
    await this.sendCommand({ cmd: 'SETTINGS', ...settings })
  }

  public async disconnect(): Promise<void> {
    if (!this.port) return
    this.isReading = false
    try {
      if (this.reader) {
        await this.reader.cancel()
      }
      // The read loop must release its lock and finish piping before the port can close
      await this.readLoopDone
    } catch (err) {
      console.error('Error during disconnect:', err)
    } finally {
      this.readLoopDone = null
      await this.releasePort()
      this.notifyConnection(false)
    }
  }
}

export const esp32SerialService = new Esp32SerialService()

