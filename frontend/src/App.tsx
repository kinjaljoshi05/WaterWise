import React, { useState, useEffect, useRef } from 'react'
import {
  ChatMessage,
  HistoryPoint,
  PlantEvent,
  PlantProfile,
  PumpState,
  SensorData,
} from './types/plant'
import { DEFAULT_PROFILE } from './data/plantProfiles'
import { assessPlantHealth } from './services/plantHealthEngine'
import { generatePlantResponse } from './services/chatEngine'
import { esp32SerialService, Esp32Telemetry } from './services/esp32SerialService'
import { firebaseCloudService, TELEMETRY_STALE_MS } from './services/firebaseService'

import { Header } from './components/Header'
import { Navigation, NavTab } from './components/Navigation'

import { HomePage } from './pages/HomePage'
import { LiveMonitoringPage } from './pages/LiveMonitoringPage'
import { TalkToPlantPage } from './pages/TalkToPlantPage'
import { PlantControlPage } from './pages/PlantControlPage'
import { HealthHistoryPage } from './pages/HealthHistoryPage'
import { PlantProfilePage } from './pages/PlantProfilePage'

export const App: React.FC = () => {
  // Navigation
  const [currentTab, setCurrentTab] = useState<NavTab>('home')

  // Plant Profile (synced with Firebase RTDB)
  const [profile, setProfile] = useState<PlantProfile>(DEFAULT_PROFILE)

  // Live Hardware Sensor State (no simulation)
  const [sensorData, setSensorData] = useState<SensorData>(() => ({
    soilMoisture: 0,
    temperature: -1,
    humidity: -1,
    light: 0,
    waterLevel: 0,
    timestamp: new Date().toISOString(),
    source: 'offline',
    hasSoil: false,
    hasWater: false,
    dhtOk: false,
  }))

  // ESP32 Hardware Link State
  const [isEsp32Connected, setIsEsp32Connected] = useState<boolean>(false)
  const [isConnectingSerial, setIsConnectingSerial] = useState<boolean>(false)
  const [esp32Telemetry, setEsp32Telemetry] = useState<Esp32Telemetry | null>(null)
  const [hasLiveHardwareData, setHasLiveHardwareData] = useState<boolean>(false)
  const [bypassTank, setBypassTank] = useState<boolean>(false)

  // Firebase Realtime Cloud Link State
  const [isFirebaseConnected, setIsFirebaseConnected] = useState<boolean>(false)

  // Real Historical Telemetry & Events from Firebase RTDB
  const [history, setHistory] = useState<HistoryPoint[]>([])
  const [events, setEvents] = useState<PlantEvent[]>([])

  // Pump State
  const [pumpState, setPumpState] = useState<PumpState>({
    status: 'idle',
    isPumpRunning: false,
    remainingTimeSeconds: 0,
    lastWateredTime: null,
    totalWateringsToday: 0,
  })

  // Chat Messenger State
  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    {
      id: 'welcome-1',
      sender: 'plant',
      text: `Hello! I'm ${DEFAULT_PROFILE.name}, your live IoT plant companion 🌱. Ask me anything about my real-time soil moisture, light, or water reservoir!`,
      timestamp: new Date().toISOString(),
      emotion: 'happy',
    },
  ])

  const profileRef = useRef(profile)
  const isEsp32ConnectedRef = useRef(isEsp32Connected)
  // Local time of the last live telemetry packet (0 = none / offline)
  const lastTelemetryAtRef = useRef(0)
  // After the user changes auto/threshold, don't let in-flight device telemetry revert the UI
  const settingsPendingUntilRef = useRef(0)
  const markSettingsPending = () => {
    settingsPendingUntilRef.current = Date.now() + 3000
  }

  useEffect(() => {
    profileRef.current = profile
  }, [profile])

  useEffect(() => {
    isEsp32ConnectedRef.current = isEsp32Connected
  }, [isEsp32Connected])

  // Helper to log real events directly to Firebase RTDB
  const addEvent = (
    type: 'watering' | 'alert' | 'mode_change' | 'system',
    title: string,
    description: string,
    severity: 'info' | 'warning' | 'critical' | 'success'
  ) => {
    const newEvt: PlantEvent = {
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      type,
      title,
      description,
      severity,
    }
    setEvents((prev) => [newEvt, ...prev.slice(0, 49)])

    if (firebaseCloudService.isConfigured()) {
      firebaseCloudService.logEvent(newEvt)
    }
  }

  // Apply real telemetry from either Firebase Cloud or direct USB Serial
  const applyLiveTelemetry = (telemetry: Esp32Telemetry, source: 'firebase' | 'esp32') => {
    lastTelemetryAtRef.current = Date.now()
    setHasLiveHardwareData(true)

    // The ESP32 decides when the pump runs, so its auto/threshold settings are the truth.
    // Without this the UI could say "auto OFF" while the board keeps auto-watering.
    const current = profileRef.current
    const deviceAuto = Boolean(telemetry.auto_w)
    const deviceThreshold = Number(telemetry.threshold)
    if (
      Date.now() > settingsPendingUntilRef.current &&
      Number.isFinite(deviceThreshold) &&
      (current.autoWatering !== deviceAuto || current.wateringThreshold !== deviceThreshold)
    ) {
      setProfile((prev) => ({ ...prev, autoWatering: deviceAuto, wateringThreshold: deviceThreshold }))
    }
    setEsp32Telemetry(telemetry)
    setBypassTank(Boolean(telemetry.bypass_tank))

    const newTemp = telemetry.dht_ok && telemetry.temp > 0 ? telemetry.temp : -1
    const newHum = telemetry.dht_ok && telemetry.hum > 0 ? telemetry.hum : -1

    const nextSensor: SensorData = {
      soilMoisture: telemetry.soil,
      temperature: newTemp,
      humidity: newHum,
      light: telemetry.light,
      waterLevel: telemetry.tank,
      timestamp: new Date().toISOString(),
      source,
      dhtOk: telemetry.dht_ok,
      hasSoil: telemetry.has_soil ?? telemetry.soil > 0,
      hasWater: telemetry.has_water ?? telemetry.tank > 0,
    }

    setSensorData(nextSensor)

    setPumpState((prev) => {
      const isRunning = telemetry.pump
      const isCooldown = !isRunning && telemetry.cooldown > 0
      const status = isRunning ? 'watering' : isCooldown ? 'cooldown' : 'idle'
      const remaining = isRunning ? telemetry.rem_time : isCooldown ? telemetry.cooldown : 0
      const completedWatering = prev.isPumpRunning && !isRunning

      return {
        status,
        isPumpRunning: isRunning,
        remainingTimeSeconds: remaining,
        // Stamp the start of a run only, not every packet while it runs
        lastWateredTime: isRunning && !prev.isPumpRunning ? new Date().toISOString() : prev.lastWateredTime,
        totalWateringsToday: completedWatering
          ? prev.totalWateringsToday + 1
          : prev.totalWateringsToday,
      }
    })

    const assessment = assessPlantHealth(nextSensor, profileRef.current)
    const now = new Date()
    const newPoint: HistoryPoint = {
      time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      moisture: telemetry.soil,
      temperature: newTemp > 0 ? newTemp : 0,
      humidity: newHum > 0 ? newHum : 0,
      light: telemetry.light,
      healthScore: assessment.score,
    }

    if (firebaseCloudService.isConfigured()) {
      firebaseCloudService.logHistoryPoint(newPoint)
    }
  }

  // ==========================================================
  // REAL-TIME FIREBASE CLOUD IOT INTEGRATION
  // ==========================================================
  useEffect(() => {
    if (!firebaseCloudService.isConfigured()) return

    const unsubCloudStatus = firebaseCloudService.onCloudStatus((connected, err) => {
      setIsFirebaseConnected(connected)
      if (err) {
        addEvent('alert', 'Firebase Cloud Notice', err, 'warning')
      }
    })

    const unsubCloudTelemetry = firebaseCloudService.onTelemetry((telemetry) => {
      if (isEsp32ConnectedRef.current) return
      applyLiveTelemetry(telemetry, 'firebase')
    })

    const unsubCloudHistory = firebaseCloudService.onHistory((points) => {
      setHistory(points)
    })

    const unsubCloudEvents = firebaseCloudService.onEvents((cloudEvents) => {
      setEvents(cloudEvents)
    })

    const unsubCloudProfile = firebaseCloudService.onProfile((cloudProfile) => {
      if (cloudProfile) {
        // Merge onto defaults so a partial/old profile in the DB can't crash the health engine
        setProfile({
          ...DEFAULT_PROFILE,
          ...cloudProfile,
          preferredMoisture: { ...DEFAULT_PROFILE.preferredMoisture, ...cloudProfile.preferredMoisture },
          preferredTemp: { ...DEFAULT_PROFILE.preferredTemp, ...cloudProfile.preferredTemp },
          preferredHumidity: { ...DEFAULT_PROFILE.preferredHumidity, ...cloudProfile.preferredHumidity },
          preferredLight: { ...DEFAULT_PROFILE.preferredLight, ...cloudProfile.preferredLight },
        })
      }
    })

    return () => {
      unsubCloudStatus()
      unsubCloudTelemetry()
      unsubCloudHistory()
      unsubCloudEvents()
      unsubCloudProfile()
    }
  }, [])

  // ==========================================================
  // REAL-TIME ESP32 SERIAL INTEGRATION (Direct USB option)
  // ==========================================================
  useEffect(() => {
    const unsubTelemetry = esp32SerialService.onTelemetry((telemetry) => {
      applyLiveTelemetry(telemetry, 'esp32')
      // Mirror USB Serial telemetry to Firebase if ESP32 is not directly on Wi-Fi
      if (firebaseCloudService.isConfigured() && !(telemetry as any).cloud) {
        firebaseCloudService.publishTelemetry(telemetry)
      }
    })

    const unsubConnection = esp32SerialService.onConnectionChange((connected, err) => {
      setIsEsp32Connected(connected)
      setIsConnectingSerial(false)
      if (connected) {
        addEvent(
          'system',
          'ESP32 Connected via USB',
          'Direct USB telemetry link active at 115200 baud.',
          'success'
        )
      } else if (err) {
        addEvent('alert', 'ESP32 USB Connection Notice', err, 'warning')
      } else {
        addEvent('system', 'ESP32 USB Disconnected', 'Using Firebase Cloud telemetry.', 'info')
      }
    })

    return () => {
      unsubTelemetry()
      unsubConnection()
    }
  }, [])

  // ==========================================================
  // OFFLINE WATCHDOG: no telemetry for a while = device offline.
  // Prevents a frozen "pump running" display when the ESP32 dies or loses Wi-Fi.
  // ==========================================================
  useEffect(() => {
    const id = setInterval(() => {
      const last = lastTelemetryAtRef.current
      if (last === 0 || Date.now() - last < TELEMETRY_STALE_MS) return
      lastTelemetryAtRef.current = 0
      setHasLiveHardwareData(false)
      setEsp32Telemetry(null)
      setSensorData((prev) => ({ ...prev, source: 'offline' }))
      setPumpState((prev) => ({ ...prev, status: 'idle', isPumpRunning: false, remainingTimeSeconds: 0 }))
      addEvent(
        'alert',
        'ESP32 Offline',
        `No telemetry for ${TELEMETRY_STALE_MS / 1000}s. Check board power and Wi-Fi/USB.`,
        'warning'
      )
    }, 3000)
    return () => clearInterval(id)
  }, [])

  const handleConnectEsp32 = async () => {
    setIsConnectingSerial(true)
    try {
      await esp32SerialService.connect()
    } catch (err: any) {
      console.warn('Connect canceled or failed:', err)
      setIsConnectingSerial(false)
    }
  }

  const handleDisconnectEsp32 = async () => {
    await esp32SerialService.disconnect()
    setIsEsp32Connected(false)
  }

  const healthAssessment = assessPlantHealth(sensorData, profile)

  // Manual Watering Command -> Direct ESP32 USB and/or Firebase Cloud RTDB
  const triggerWateringCycle = async (durationSeconds: number, reason: string) => {
    if (!isEsp32Connected && !isFirebaseConnected) {
      addEvent(
        'alert',
        'Not Connected',
        'Cannot start watering: neither Firebase Cloud nor ESP32 USB is connected.',
        'critical'
      )
      return
    }

    // Send over ONE channel only (USB preferred) so the ESP32 never gets duplicate PUMP_ON.
    // No force flag: the firmware's empty-tank lockout stays active; use the Bypass toggle deliberately.
    if (isEsp32Connected) {
      await esp32SerialService.startWatering(durationSeconds)
    } else {
      await firebaseCloudService.startWatering(durationSeconds)
    }

    addEvent(
      'watering',
      'Watering Command Sent',
      `${reason} (${durationSeconds}s). Dispatched to ESP32.`,
      'info'
    )
  }

  // Emergency Stop Kill Switch
  const handleEmergencyStop = async () => {
    if (!isEsp32Connected && !isFirebaseConnected) {
      addEvent('alert', 'Stop Not Sent', 'Neither ESP32 USB nor Firebase Cloud is connected.', 'critical')
      return
    }
    if (isEsp32Connected) {
      await esp32SerialService.stopWatering()
    }
    if (isFirebaseConnected) {
      await firebaseCloudService.stopWatering()
    }
    addEvent('alert', 'Manual Emergency Stop', 'User triggered immediate pump shutdown.', 'warning')
  }

  // Chat message sending (uses live sensorData)
  const handleSendMessage = (text: string) => {
    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}`,
      sender: 'user',
      text,
      timestamp: new Date().toISOString(),
    }

    setMessages((prev) => [...prev, userMsg])

    setTimeout(() => {
      const replyText = generatePlantResponse(
        text,
        sensorData,
        profile,
        healthAssessment,
        pumpState
      )

      const plantMsg: ChatMessage = {
        id: `reply-${Date.now()}`,
        sender: 'plant',
        text: replyText,
        timestamp: new Date().toISOString(),
        emotion: healthAssessment.emotion,
      }

      setMessages((prev) => [...prev, plantMsg])
    }, 300)
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col font-sans">
      <Header
        plantName={profile.name}
        speciesDisplayName={profile.speciesDisplayName}
        isEsp32Connected={isEsp32Connected}
        isConnectingSerial={isConnectingSerial}
        onConnectEsp32={handleConnectEsp32}
        onDisconnectEsp32={handleDisconnectEsp32}
        isFirebaseConfigured={firebaseCloudService.isConfigured()}
        isFirebaseConnected={isFirebaseConnected}
        hasLiveHardwareData={hasLiveHardwareData}
      />

      <Navigation
        currentTab={currentTab}
        onSelectTab={setCurrentTab}
        hasAlert={sensorData.waterLevel < 20 || healthAssessment.score < 60}
      />

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 py-4">
        {currentTab === 'home' && (
          <HomePage
            sensorData={sensorData}
            profile={profile}
            health={healthAssessment}
            pumpState={pumpState}
            onNavigateTab={setCurrentTab}
            onTriggerQuickWater={() => triggerWateringCycle(5, 'Manual quick watering from Home')}
            onEmergencyStop={handleEmergencyStop}
          />
        )}

        {currentTab === 'live' && (
          <LiveMonitoringPage
            sensorData={sensorData}
            profile={profile}
            health={healthAssessment}
            history={history}
          />
        )}

        {currentTab === 'chat' && (
          <TalkToPlantPage
            sensorData={sensorData}
            profile={profile}
            health={healthAssessment}
            pumpState={pumpState}
            messages={messages}
            onSendMessage={handleSendMessage}
            onClearMessages={() => setMessages([])}
          />
        )}

        {currentTab === 'control' && (
          <PlantControlPage
            sensorData={sensorData}
            profile={profile}
            pumpState={pumpState}
            isEsp32Connected={isEsp32Connected}
            isFirebaseConnected={isFirebaseConnected}
            esp32Telemetry={esp32Telemetry}
            bypassTank={bypassTank}
            onToggleAutoWatering={() => {
              const next = !profile.autoWatering
              const updated = { ...profile, autoWatering: next }
              setProfile(updated)
              markSettingsPending()
              if (isEsp32Connected) {
                esp32SerialService.setAutoWatering(next)
              }
              if (isFirebaseConnected) {
                firebaseCloudService.syncProfile(updated)
                firebaseCloudService.setAutoWatering(next)
              }
              addEvent(
                'mode_change',
                'Auto-Watering Toggled',
                `Switched to ${next ? 'Automatic' : 'Manual'} mode`,
                'info'
              )
            }}
            onTriggerManualWater={(dur) => triggerWateringCycle(dur, 'Manual user command')}
            onEmergencyStop={handleEmergencyStop}
            onUpdateWateringThreshold={(th) => {
              const updated = { ...profile, wateringThreshold: th }
              setProfile(updated)
              markSettingsPending()
              if (isEsp32Connected) {
                esp32SerialService.setThreshold(th)
              }
              if (isFirebaseConnected) {
                firebaseCloudService.syncProfile(updated)
                firebaseCloudService.setThreshold(th)
              }
            }}
            onToggleBypassTank={() => {
              const next = !bypassTank
              setBypassTank(next)
              if (isEsp32Connected) {
                esp32SerialService.setBypassTank(next)
              }
              if (isFirebaseConnected) {
                firebaseCloudService.setBypassTank(next)
              }
            }}
          />
        )}

        {currentTab === 'history' && (
          <HealthHistoryPage
            history={history}
            events={events}
            profile={profile}
          />
        )}

        {currentTab === 'profile' && (
          <PlantProfilePage
            key={`${profile.id}-${profile.wateringThreshold}-${profile.autoWatering}`}
            currentProfile={profile}
            onSaveProfile={(updated) => {
              setProfile(updated)
              markSettingsPending()
              const settings = { auto: updated.autoWatering, threshold: updated.wateringThreshold }
              if (isEsp32Connected) {
                esp32SerialService.sendSettings(settings)
              }
              if (isFirebaseConnected) {
                firebaseCloudService.syncProfile(updated)
                // One combined command: two separate writes would overwrite each other
                firebaseCloudService.sendSettings(settings)
              }
              addEvent(
                'mode_change',
                'Plant Profile Updated',
                `Saved ${updated.name} (${updated.speciesDisplayName}) to Firebase.`,
                'info'
              )
            }}
          />
        )}
      </main>
    </div>
  )
}

export default App
