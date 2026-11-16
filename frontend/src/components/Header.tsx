import React from 'react'
import { SlidersHorizontal, Sprout, Usb, CheckCircle2, PauseCircle, PlayCircle, Radio, Cloud, CloudOff } from 'lucide-react'
import { DataSource, SimulationScenario } from '../types/plant'

interface HeaderProps {
  plantName: string
  speciesDisplayName: string
  dataSource: DataSource
  currentScenario: SimulationScenario
  isAutoFluctuating: boolean
  isSimulationActive: boolean
  onToggleSimulation: () => void
  onOpenSimulationModal: () => void
  isEsp32Connected: boolean
  isConnectingSerial: boolean
  onConnectEsp32: () => void
  onDisconnectEsp32: () => void
  isFirebaseConfigured?: boolean
  isFirebaseConnected?: boolean
}

export const Header: React.FC<HeaderProps> = ({
  plantName,
  speciesDisplayName,
  dataSource,
  currentScenario,
  isSimulationActive,
  onToggleSimulation,
  onOpenSimulationModal,
  isEsp32Connected,
  isConnectingSerial,
  onConnectEsp32,
  onDisconnectEsp32,
  isFirebaseConfigured = false,
  isFirebaseConnected = false,
}) => {
  return (
    <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-md border-b border-emerald-100 shadow-xs px-4 py-3">
      <div className="max-w-4xl mx-auto flex items-center justify-between gap-2">
        {/* Brand & Plant Name */}
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-400 flex items-center justify-center text-white shadow-sm shadow-emerald-200">
            <Sprout className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-bold text-slate-800 text-base leading-tight tracking-tight">
                {plantName}
              </h1>
              <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                {speciesDisplayName}
              </span>
            </div>
            <p className="text-xs text-slate-500 font-medium">Plant Buddy IoT Companion</p>
          </div>
        </div>

        {/* Status Pills & Connect / Simulation Controls */}
        <div className="flex items-center gap-2 flex-wrap justify-end">
          {/* CLOUD (FIREBASE) BADGE */}
          {isFirebaseConfigured && (
            <span
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border shadow-xs transition-all ${
                isFirebaseConnected
                  ? 'bg-sky-500 text-white border-sky-400'
                  : 'bg-slate-100 text-slate-600 border-slate-300'
              }`}
              title={
                isFirebaseConnected
                  ? 'Connected to Firebase Realtime Database. Cloud Telemetry & Remote Control active!'
                  : 'Connecting to Firebase Cloud...'
              }
            >
              {isFirebaseConnected ? (
                <>
                  <Cloud className="w-3.5 h-3.5 text-sky-100 animate-pulse" />
                  <span>CLOUD LIVE</span>
                </>
              ) : (
                <>
                  <CloudOff className="w-3.5 h-3.5 text-slate-400" />
                  <span>CLOUD OFFLINE</span>
                </>
              )}
            </span>
          )}

          {/* SIMULATION ENGINE ON/OFF TOGGLE BUTTON */}
          <button
            onClick={onToggleSimulation}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer shadow-xs ${
              isSimulationActive
                ? 'bg-amber-500 hover:bg-amber-600 text-white animate-pulse'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
            title={
              isSimulationActive
                ? 'Click to STOP simulation engine and use real live ESP32 hardware sensors only'
                : 'Simulation stopped. Click to enable simulated data presets.'
            }
          >
            {isSimulationActive ? (
              <>
                <PauseCircle className="w-3.5 h-3.5" />
                <span>STOP SIMULATION</span>
              </>
            ) : (
              <>
                <Radio className="w-3.5 h-3.5 text-emerald-200 animate-ping" />
                <span>LIVE SENSORS ONLY</span>
              </>
            )}
          </button>

          {/* USB CONNECT BUTTON */}
          {isEsp32Connected ? (
            <button
              onClick={onDisconnectEsp32}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-emerald-500 text-white shadow-xs hover:bg-emerald-600 transition-all cursor-pointer"
              title="Click to disconnect USB Serial"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>ESP32 LIVE (115200)</span>
            </button>
          ) : (
            <button
              onClick={onConnectEsp32}
              disabled={isConnectingSerial}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-all cursor-pointer disabled:opacity-50"
              title="Connect to ESP32 over USB via Web Serial"
            >
              <Usb className="w-3.5 h-3.5" />
              <span>{isConnectingSerial ? 'Connecting...' : 'Connect ESP32 (USB)'}</span>
            </button>
          )}

          {/* SIMULATED / HARDWARE BADGE */}
          {isSimulationActive ? (
            <button
              onClick={onOpenSimulationModal}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition-all cursor-pointer bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100"
              title="Click to change simulation scenario or settings"
            >
              <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
              <span className="tracking-wide">SIM ({currentScenario.toUpperCase()})</span>
              <SlidersHorizontal className="w-3.5 h-3.5 ml-0.5 text-amber-700" />
            </button>
          ) : (
            <span
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border bg-emerald-50 text-emerald-800 border-emerald-300"
              title="Hardware live data active. Simulation engine is off."
            >
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span className="tracking-wide">{isEsp32Connected ? 'HARDWARE ACTIVE' : 'NO SIMULATION'}</span>
            </span>
          )}
        </div>
      </div>
    </header>
  )
}
