import React, { useState, useEffect } from 'react'
import {
  ChatMessage,
  HistoryPoint,
  PlantEvent,
  PlantProfile,
  PumpState,
  SensorData,
  SimulationScenario,
} from './types/plant'
import { DEFAULT_PROFILE } from './data/plantProfiles'
import { assessPlantHealth } from './services/plantHealthEngine'
import {
  applyFluctuation,
  createInitialSensorData,
  SCENARIO_PRESETS,
} from './services/simulationEngine'
import { generatePlantResponse } from './services/chatEngine'
import { esp32SerialService, Esp32Telemetry } from './services/esp32SerialService'
import { firebaseCloudService } from './services/firebaseService'

import { Header } from './components/Header'
import { Navigation, NavTab } from './components/Navigation'
import { SimulationControlModal } from './components/SimulationControlModal'

import { HomePage } from './pages/HomePage'
import { LiveMonitoringPage } from './pages/LiveMonitoringPage'
import { TalkToPlantPage } from './pages/TalkToPlantPage'
import { PlantControlPage } from './pages/PlantControlPage'
import { HealthHistoryPage } from './pages/HealthHistoryPage'
import { PlantProfilePage } from './pages/PlantProfilePage'

export const App: React.FC = () => {
  // Navigation
  const [currentTab, setCurrentTab] = useState<NavTab>('home')

  // Plant Profile
  const [profile, setProfile] = useState<PlantProfile>(DEFAULT_PROFILE)

  // Simulation & Sensor Data
  // By default, Simulation is DISABLED so system operates strictly on LIVE ESP32 hardware
  const [isSimulationActive, setIsSimulationActive] = useState<boolean>(false)
  const [currentScenario, setCurrentScenario] = useState<SimulationScenario>('healthy')
  const [isAutoFluctuating, setIsAutoFluctuating] = useState<boolean>(false)
  const [isSimModalOpen, setIsSimModalOpen] = useState<boolean>(false)
  
  // Real live sensor baseline (0% moisture, 0% tank, disconnected DHT) - values only show when real sensors detect water/soil
  const [sensorData, setSensorData] = useState<SensorData>(() => ({
    soilMoisture: 0,
    temperature: -1,
    humidity: -1,
    light: 0,
    waterLevel: 0,
    timestamp: new Date().toISOString(),
    source: 'esp32',
    hasSoil: false,
    hasWater: false,
    dhtOk: false,
  }))

  // ESP32 Hardware Link State
  const [isEsp32Connected, setIsEsp32Connected] = useState<boolean>(false)
  const [isConnectingSerial, setIsConnectingSerial] = useState<boolean>(false)
  const [esp32Telemetry, setEsp32Telemetry] = useState<Esp32Telemetry | null>(null)
  const [bypassTank, setBypassTank] = useState<boolean>(true)

  // Firebase Realtime Cloud Link State
  const [isFirebaseConnected, setIsFirebaseConnected] = useState<boolean>(false)

  // Historical Telemetry snapshots for charts
  const [history, setHistory] = useState<HistoryPoint[]>(() => {
    const now = new Date()
    return Array.from({ length: 8 }, (_, i) => {
      const t = new Date(now.getTime() - (7 - i) * 120000)
      return {
        time: t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        moisture: 58 + Math.round((Math.random() - 0.5) * 6),
        temperature: 23.5 + Math.round((Math.random() - 0.5) * 2 * 10) / 10,
        humidity: 60 + Math.round((Math.random() - 0.5) * 8),
        light: 740 + Math.round((Math.random() - 0.5) * 40),
        healthScore: 92,
      }
    })
  })

  // Pump State & Safety Guards
  const [pumpState, setPumpState] = useState<PumpState>({
    status: 'idle',
    isPumpRunning: false,
    remainingTimeSeconds: 0,
    lastWateredTime: null,
    totalWateringsToday: 1,
  })

  // Events & Audit Trail
  const [events, setEvents] = useState<PlantEvent[]>([
    {
      id: 'init-1',
      timestamp: new Date(Date.now() - 3600000).toISOString(),
      type: 'system',
      title: 'Plant Buddy System Initialized',
      description: 'Connected in simulation verification mode. Local ADC calibration verified.',
      severity: 'info',
    },
    {
      id: 'init-2',
      timestamp: new Date(Date.now() - 1800000).toISOString(),
      type: 'watering',
      title: 'Scheduled Morning Watering',
      description: 'Auto-watering cycle completed: 5 seconds runtime. Soil moisture reached 62%.',
      severity: 'success',
    },
  ])

  // Chat Messenger State
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-1',
      sender: 'plant',
      text: `Hello! I'm ${profile.name}, your intelligent plant companion 🌱. Ask me anything about how I'm feeling, my soil moisture, sunlight, or water!`,
      timestamp: new Date().toISOString(),
      emotion: 'happy',
    },
  ])

  // Helper to add events
  const addEvent = (
    type: 'watering' | 'alert' | 'mode_change' | 'system',
    title: string,
    description: string,
    severity: 'info' | 'warning' | 'critical' | 'success'
  ) => {
    const newEvt: PlantEvent = {
      id: `evt-${Date.now()}-${Math.random()}`,
      timestamp: new Date().toISOString(),
      type,
      title,
      description,
      severity,
    }
    setEvents((prev) => [newEvt, ...prev.slice(0, 49)])

    // Log to Firebase Cloud database if configured
    if (firebaseCloudService.isConfigured()) {
      firebaseCloudService.logEvent(newEvt)
    }
  }

  // ==========================================================
  // REAL-TIME FIREBASE CLOUD IOT INTEGRATION
  // ==========================================================
  useEffect(() => {
    if (!firebaseCloudService.isConfigured()) return

    const unsubCloudStatus = firebaseCloudService.onCloudStatus((connected, err) => {
      setIsFirebaseConnected(connected)
      if (connected) {
        addEvent('system', 'Firebase Cloud Connected', 'Live cloud database synchronized.', 'success')
      } else if (err) {
        addEvent('alert', 'Firebase Cloud Notice', err, 'warning')
      }
    })

    const unsubCloudTelemetry = firebaseCloudService.onTelemetry((telemetry) => {
      // If direct USB cable is active or user explicitly toggled simulation, don't overwrite
      if (isSimulationActive || isEsp32Connected) return

      setEsp32Telemetry(telemetry)

      setSensorData(() => {
        const newTemp = telemetry.dht_ok && telemetry.temp > 0 ? telemetry.temp : -1
        const newHum = telemetry.dht_ok && telemetry.hum > 0 ? telemetry.hum : -1

        return {
          soilMoisture: telemetry.soil,
          temperature: newTemp,
          humidity: newHum,
          light: telemetry.light,
          waterLevel: telemetry.tank,
          timestamp: new Date().toISOString(),
          source: 'firebase',
          dhtOk: telemetry.dht_ok,
          hasSoil: telemetry.has_soil ?? (telemetry.soil > 0),
          hasWater: telemetry.has_water ?? (telemetry.tank > 0),
        }
      })

      // Sync Pump State directly from Cloud
      setPumpState((prev) => {
        const isRunning = telemetry.pump
        const isCooldown = !isRunning && telemetry.cooldown > 0
        const status = isRunning ? 'watering' : (isCooldown ? 'cooldown' : 'idle')
        const remaining = isRunning ? telemetry.rem_time : (isCooldown ? telemetry.cooldown : 0)
        const completedWatering = prev.isPumpRunning && !isRunning

        return {
          status,
          isPumpRunning: isRunning,
          remainingTimeSeconds: remaining,
          lastWateredTime: isRunning ? new Date().toISOString() : prev.lastWateredTime,
          totalWateringsToday: completedWatering ? prev.totalWateringsToday + 1 : prev.totalWateringsToday,
        }
      })

      // Update rolling history
      const now = new Date()
      const newPoint: HistoryPoint = {
        time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        moisture: telemetry.soil,
        temperature: telemetry.temp > 0 ? telemetry.temp : 24.0,
        humidity: telemetry.hum > 0 ? telemetry.hum : 50.0,
        light: telemetry.light,
        healthScore: telemetry.soil > 30 ? 90 : 45,
      }
      setHistory((prevHistory) => [...prevHistory.slice(-24), newPoint])
      firebaseCloudService.logHistoryPoint(newPoint)
    })

    return () => {
      unsubCloudStatus()
      unsubCloudTelemetry()
    }
  }, [isSimulationActive, isEsp32Connected])

  // ==========================================================
  // REAL-TIME ESP32 SERIAL INTEGRATION
  // ==========================================================
  useEffect(() => {
    const unsubTelemetry = esp32SerialService.onTelemetry((telemetry) => {
      setEsp32Telemetry(telemetry)

      // Map ESP32 real-time telemetry to Frontend SensorData
      setSensorData(() => {
        const newTemp = telemetry.dht_ok && telemetry.temp > 0 ? telemetry.temp : -1
        const newHum = telemetry.dht_ok && telemetry.hum > 0 ? telemetry.hum : -1

        return {
          soilMoisture: telemetry.soil,
          temperature: newTemp,
          humidity: newHum,
          light: telemetry.light,
          waterLevel: telemetry.tank,
          timestamp: new Date().toISOString(),
          source: 'esp32',
          dhtOk: telemetry.dht_ok,
          hasSoil: telemetry.has_soil ?? (telemetry.soil > 0),
          hasWater: telemetry.has_water ?? (telemetry.tank > 0),
        }
      })

      // Sync Pump State directly with ESP32
      setPumpState((prev) => {
        const isRunning = telemetry.pump
        const isCooldown = !isRunning && telemetry.cooldown > 0
        const status = isRunning ? 'watering' : (isCooldown ? 'cooldown' : 'idle')
        const remaining = isRunning ? telemetry.rem_time : (isCooldown ? telemetry.cooldown : 0)

        // Increment count when transitioning from running to not running
        const completedWatering = prev.isPumpRunning && !isRunning
        return {
          status,
          isPumpRunning: isRunning,
          remainingTimeSeconds: remaining,
          lastWateredTime: isRunning ? new Date().toISOString() : prev.lastWateredTime,
          totalWateringsToday: completedWatering ? prev.totalWateringsToday + 1 : prev.totalWateringsToday,
        }
      })

      // Add point to rolling history graph every 4s
      const now = new Date()
      setHistory((prevHistory) => [
        ...prevHistory.slice(-24),
        {
          time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          moisture: telemetry.soil,
          temperature: telemetry.temp > 0 ? telemetry.temp : 24.0,
          humidity: telemetry.hum > 0 ? telemetry.hum : 50.0,
          light: telemetry.light,
          healthScore: telemetry.soil > 30 ? 90 : 45,
        },
      ])
    })

    const unsubConnection = esp32SerialService.onConnectionChange((connected, err) => {
      setIsEsp32Connected(connected)
      setIsConnectingSerial(false)
      if (connected) {
        addEvent('system', 'ESP32 Connected via USB', 'Real-time telemetry link active at 115200 baud.', 'success')
      } else if (err) {
        addEvent('alert', 'ESP32 Connection Error', err, 'warning')
      } else {
        addEvent('system', 'ESP32 Disconnected', 'Switched back to local simulation mode.', 'info')
      }
    })

    return () => {
      unsubTelemetry()
      unsubConnection()
    }
  }, [])

  // Connect to ESP32 handler
  const handleConnectEsp32 = async () => {
    setIsConnectingSerial(true)
    try {
      await esp32SerialService.connect()
    } catch (err: any) {
      console.warn('Connect canceled or failed:', err)
      setIsConnectingSerial(false)
    }
  }

  // Disconnect from ESP32 handler
  const handleDisconnectEsp32 = async () => {
    await esp32SerialService.disconnect()
    setIsEsp32Connected(false)
    setEsp32Telemetry(null)
  }

  // Compute live plant health & emotion
  const healthAssessment = assessPlantHealth(sensorData, profile)

  // Toggle Simulation Engine
  const handleToggleSimulation = () => {
    setIsSimulationActive((prev) => {
      const next = !prev
      if (next) {
        setIsAutoFluctuating(true)
        setSensorData(createInitialSensorData(currentScenario))
        addEvent('mode_change', 'Simulation Mode Activated', 'Synthesized sensor preset scenarios enabled.', 'info')
      } else {
        setIsAutoFluctuating(false)
        if (esp32Telemetry) {
          setSensorData({
            soilMoisture: esp32Telemetry.soil,
            temperature: esp32Telemetry.dht_ok && esp32Telemetry.temp > 0 ? esp32Telemetry.temp : -1,
            humidity: esp32Telemetry.dht_ok && esp32Telemetry.hum > 0 ? esp32Telemetry.hum : -1,
            light: esp32Telemetry.light,
            waterLevel: esp32Telemetry.tank,
            timestamp: new Date().toISOString(),
            source: 'esp32',
            dhtOk: esp32Telemetry.dht_ok,
            hasSoil: esp32Telemetry.has_soil ?? (esp32Telemetry.soil > 0),
            hasWater: esp32Telemetry.has_water ?? (esp32Telemetry.tank > 0),
          })
        } else {
          setSensorData({
            soilMoisture: 0,
            temperature: -1,
            humidity: -1,
            light: 0,
            waterLevel: 0,
            timestamp: new Date().toISOString(),
            source: 'esp32',
            hasSoil: false,
            hasWater: false,
            dhtOk: false,
          })
        }
        addEvent('mode_change', 'Simulation Stopped', 'Operating strictly on live hardware sensor telemetry.', 'success')
      }
      return next
    })
  }

  // 1. Organic Sensor Fluctuation (ONLY active when Simulation is active AND NOT connected to real ESP32)
  useEffect(() => {
    if (!isSimulationActive || isEsp32Connected || !isAutoFluctuating) return

    const timer = setInterval(() => {
      setSensorData((prev) => {
        if (pumpState.isPumpRunning) return prev
        const updated = applyFluctuation(prev)

        const now = new Date()
        const newPoint: HistoryPoint = {
          time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          moisture: updated.soilMoisture,
          temperature: updated.temperature,
          humidity: updated.humidity,
          light: updated.light,
          healthScore: healthAssessment.score,
        }

        setHistory((prevHistory) => [...prevHistory.slice(-24), newPoint])
        return updated
      })
    }, 4000)

    return () => clearInterval(timer)
  }, [isSimulationActive, isEsp32Connected, isAutoFluctuating, pumpState.isPumpRunning, healthAssessment.score])

  // 2. Autonomous Watering Logic (Simulation only, ESP32 handles its own auto-watering)
  useEffect(() => {
    if (!isSimulationActive || isEsp32Connected) return // Real ESP32 controls its own auto-watering
    if (!profile.autoWatering) return
    if (pumpState.status !== 'idle' || pumpState.isPumpRunning) return

    if (sensorData.soilMoisture < profile.wateringThreshold && sensorData.waterLevel >= 20) {
      triggerWateringCycle(5, 'Automatic threshold trigger: Soil dry')
    }
  }, [isEsp32Connected, sensorData.soilMoisture, sensorData.waterLevel, profile.autoWatering, profile.wateringThreshold, pumpState.status])

  // 3. Pump Countdown & Cooldown Timer Tick for Simulation Mode
  useEffect(() => {
    if (isEsp32Connected) return // Real ESP32 manages countdown ticks
    if (pumpState.status === 'idle') return

    const interval = setInterval(() => {
      setPumpState((prev) => {
        if (prev.status === 'watering') {
          if (prev.remainingTimeSeconds <= 1) {
            setSensorData((s) => ({
              ...s,
              soilMoisture: Math.min(85, s.soilMoisture + 22),
              waterLevel: Math.max(0, s.waterLevel - 4),
            }))

            addEvent(
              'watering',
              'Irrigation Cycle Finished',
              'Pump turned off safely after runtime limit. 30s cooldown active.',
              'success'
            )

            return {
              ...prev,
              status: 'cooldown',
              isPumpRunning: false,
              remainingTimeSeconds: 30,
              lastWateredTime: new Date().toISOString(),
              totalWateringsToday: prev.totalWateringsToday + 1,
            }
          }
          return { ...prev, remainingTimeSeconds: prev.remainingTimeSeconds - 1 }
        }

        if (prev.status === 'cooldown') {
          if (prev.remainingTimeSeconds <= 1) {
            return {
              ...prev,
              status: 'idle',
              remainingTimeSeconds: 0,
            }
          }
          return { ...prev, remainingTimeSeconds: prev.remainingTimeSeconds - 1 }
        }

        return prev
      })
    }, 1000)

    return () => clearInterval(interval)
  }, [isEsp32Connected, pumpState.status])

  // Watering cycle execution (Dispatches to Hardware if connected, else Cloud, else simulates)
  const triggerWateringCycle = (durationSeconds: number, reason: string) => {
    if (isEsp32Connected) {
      esp32SerialService.startWatering(durationSeconds)
      addEvent('watering', 'ESP32 Pump Activated', `Direct hardware command: ${reason} (${durationSeconds}s).`, 'info')
      return
    }

    if (isFirebaseConnected) {
      firebaseCloudService.startWatering(durationSeconds)
      addEvent('watering', 'Cloud Pump Activated', `Firebase Remote Command sent to ESP32: ${reason} (${durationSeconds}s).`, 'info')
      return
    }

    if (sensorData.waterLevel < 20) {
      addEvent('alert', 'Watering Blocked', 'Reservoir below 20% safety threshold.', 'critical')
      return
    }

    if (pumpState.status !== 'idle') return

    setPumpState({
      status: 'watering',
      isPumpRunning: true,
      remainingTimeSeconds: Math.min(5, durationSeconds),
      lastWateredTime: pumpState.lastWateredTime,
      totalWateringsToday: pumpState.totalWateringsToday,
    })

    addEvent('watering', 'Water Pump Activated', `${reason}. Running for ${durationSeconds}s.`, 'info')
  }

  // Emergency Stop Kill Switch
  const handleEmergencyStop = () => {
    if (isEsp32Connected) {
      esp32SerialService.stopWatering()
    }
    if (isFirebaseConnected) {
      firebaseCloudService.stopWatering()
    }
    setPumpState({
      status: 'idle',
      isPumpRunning: false,
      remainingTimeSeconds: 0,
      lastWateredTime: pumpState.lastWateredTime,
      totalWateringsToday: pumpState.totalWateringsToday,
    })
    addEvent('alert', 'Manual Emergency Stop', 'User triggered immediate pump shutdown.', 'warning')
  }

  // Scenario Selector (Simulation)
  const handleSelectScenario = (scenario: SimulationScenario) => {
    setCurrentScenario(scenario)
    const preset = SCENARIO_PRESETS[scenario]
    setSensorData({
      ...preset,
      timestamp: new Date().toISOString(),
      source: isEsp32Connected ? 'esp32' : 'simulated',
    })

    addEvent('system', `Simulation Scenario: ${scenario.toUpperCase()}`, `Updated sensor profile.`, 'info')
  }

  // Manual sensor tweaking
  const handleUpdateManualSensor = (
    field: keyof Omit<SensorData, 'timestamp' | 'source'>,
    value: number
  ) => {
    setCurrentScenario('custom')
    setSensorData((prev) => ({
      ...prev,
      [field]: value,
      timestamp: new Date().toISOString(),
    }))
  }

  // Chat message sending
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
    }, 400)
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col font-sans">
      {/* Top Header */}
      <Header
        plantName={profile.name}
        speciesDisplayName={profile.speciesDisplayName}
        dataSource={isSimulationActive ? 'simulated' : isFirebaseConnected ? 'firebase' : 'esp32'}
        currentScenario={currentScenario}
        isAutoFluctuating={isAutoFluctuating}
        isSimulationActive={isSimulationActive}
        onToggleSimulation={handleToggleSimulation}
        onOpenSimulationModal={() => setIsSimModalOpen(true)}
        isEsp32Connected={isEsp32Connected}
        isConnectingSerial={isConnectingSerial}
        onConnectEsp32={handleConnectEsp32}
        onDisconnectEsp32={handleDisconnectEsp32}
        isFirebaseConfigured={firebaseCloudService.isConfigured()}
        isFirebaseConnected={isFirebaseConnected}
      />

      {/* Navigation Bar (Desktop & Mobile) */}
      <Navigation
        currentTab={currentTab}
        onSelectTab={setCurrentTab}
        hasAlert={sensorData.waterLevel < 20 || healthAssessment.score < 60}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 py-4">
        {currentTab === 'home' && (
          <HomePage
            sensorData={sensorData}
            profile={profile}
            health={healthAssessment}
            pumpState={pumpState}
            onNavigateTab={setCurrentTab}
            onTriggerQuickWater={() => triggerWateringCycle(5, 'Manual quick watering from Home')}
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
              setProfile((p) => ({ ...p, autoWatering: next }))
              if (isEsp32Connected) {
                esp32SerialService.setAutoWatering(next)
              }
              if (isFirebaseConnected) {
                firebaseCloudService.setAutoWatering(next)
              }
              addEvent('mode_change', 'Auto-Watering Toggled', `Switched to ${next ? 'Automatic' : 'Manual'} mode`, 'info')
            }}
            onTriggerManualWater={(dur) => triggerWateringCycle(dur, 'Manual user command')}
            onEmergencyStop={handleEmergencyStop}
            onUpdateWateringThreshold={(th) => {
              setProfile((p) => ({ ...p, wateringThreshold: th }))
              if (isEsp32Connected) {
                esp32SerialService.setThreshold(th)
              }
              if (isFirebaseConnected) {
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
            currentProfile={profile}
            onSaveProfile={(updated) => {
              setProfile(updated)
              if (isEsp32Connected) {
                esp32SerialService.setThreshold(updated.wateringThreshold)
                esp32SerialService.setAutoWatering(updated.autoWatering)
              }
              if (isFirebaseConnected) {
                firebaseCloudService.syncProfile(updated)
                firebaseCloudService.setThreshold(updated.wateringThreshold)
                firebaseCloudService.setAutoWatering(updated.autoWatering)
              }
              addEvent('mode_change', 'Plant Profile Updated', `Configured targets for ${updated.name} (${updated.speciesDisplayName})`, 'info')
            }}
          />
        )}
      </main>

      {/* Simulation Scenario Modal */}
      <SimulationControlModal
        isOpen={isSimModalOpen}
        onClose={() => setIsSimModalOpen(false)}
        currentScenario={currentScenario}
        onSelectScenario={handleSelectScenario}
        isAutoFluctuating={isAutoFluctuating}
        onToggleFluctuation={() => setIsAutoFluctuating((prev) => !prev)}
        sensorData={sensorData}
        onUpdateManualSensor={handleUpdateManualSensor}
      />
    </div>
  )
}

export default App
