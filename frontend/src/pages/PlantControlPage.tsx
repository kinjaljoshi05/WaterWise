import React, { useState } from 'react'
import {
  Power,
  Droplet,
  ShieldAlert,
  ShieldCheck,
  Clock,
  CheckCircle2,
  StopCircle,
  Cpu,
} from 'lucide-react'
import { PlantProfile, PumpState, SensorData } from '../types/plant'
import { Esp32Telemetry } from '../services/esp32SerialService'

interface PlantControlPageProps {
  sensorData: SensorData
  profile: PlantProfile
  pumpState: PumpState
  isEsp32Connected: boolean
  isFirebaseConnected?: boolean
  esp32Telemetry: Esp32Telemetry | null
  bypassTank: boolean
  onToggleAutoWatering: () => void
  onTriggerManualWater: (durationSeconds: number) => void
  onEmergencyStop: () => void
  onUpdateWateringThreshold: (threshold: number) => void
  onToggleBypassTank: () => void
}

export const PlantControlPage: React.FC<PlantControlPageProps> = ({
  sensorData,
  profile,
  pumpState,
  isEsp32Connected,
  isFirebaseConnected = false,
  esp32Telemetry,
  bypassTank,
  onToggleAutoWatering,
  onTriggerManualWater,
  onEmergencyStop,
  onUpdateWateringThreshold,
  onToggleBypassTank,
}) => {
  const [selectedDuration, setSelectedDuration] = useState<number>(5)
  // Slider value while dragging; the command is sent once on release, not on every pixel
  const [draftThreshold, setDraftThreshold] = useState<number | null>(null)
  const shownThreshold = draftThreshold ?? profile.wateringThreshold
  const commitThreshold = () => {
    if (draftThreshold !== null && draftThreshold !== profile.wateringThreshold) {
      onUpdateWateringThreshold(draftThreshold)
    }
    setDraftThreshold(null)
  }
  const isConnectedToHardware = isEsp32Connected || isFirebaseConnected
  const isTankLow = !bypassTank && sensorData.waterLevel < 20
  const isTankEmpty = !bypassTank && sensorData.waterLevel <= 0
  const isSoilProbeDisconnected = sensorData.soilMoisture <= 0 && (sensorData.source === 'esp32' || sensorData.source === 'firebase')

  const activeTelemetry: Esp32Telemetry | null = esp32Telemetry || (sensorData.source === 'firebase' ? {
    soil: sensorData.soilMoisture,
    soil_raw: 0,
    temp: sensorData.temperature,
    hum: sensorData.humidity,
    dht_ok: sensorData.dhtOk ?? (sensorData.temperature > 0),
    light: sensorData.light,
    tank: sensorData.waterLevel,
    tank_raw: 0,
    pump: pumpState.isPumpRunning,
    auto_w: profile.autoWatering,
    threshold: profile.wateringThreshold,
    rem_time: pumpState.remainingTimeSeconds,
    cooldown: 0,
    bypass_tank: bypassTank,
  } : null)

  const getPumpStatusBadge = () => {
    switch (pumpState.status) {
      case 'watering':
        return (
          <span className="flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-sky-100 text-sky-800 border border-sky-300 animate-pulse">
            <span className="w-2 h-2 rounded-full bg-sky-500 animate-ping" />
            WATERING ({pumpState.remainingTimeSeconds}s)
          </span>
        )
      case 'cooldown':
        return (
          <span className="flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-300">
            <Clock className="w-3.5 h-3.5 text-amber-600" />
            COOLDOWN ({pumpState.remainingTimeSeconds}s)
          </span>
        )
      case 'inhibited':
        return (
          <span className="flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-rose-100 text-rose-800 border border-rose-300">
            <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
            SAFETY INHIBITED
          </span>
        )
      default:
        return (
          <span className="flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-300">
            <span className="w-2 h-2 rounded-full bg-slate-400" />
            IDLE / READY
          </span>
        )
      }
  }

  return (
    <div className="space-y-6 pb-20 md:pb-8 animate-in fade-in duration-300">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
        <div>
          <h2 className="text-xl font-bold text-slate-800">Irrigation & Pump Control</h2>
          <p className="text-xs text-slate-500">
            {isEsp32Connected
              ? 'ESP32 DevKit V1 hardware direct connection (USB Serial 115200 baud)'
              : isFirebaseConnected
              ? 'Firebase Cloud Realtime Database active (Remote Over-the-Air IoT Control)'
              : 'Waiting for Firebase Cloud or USB Serial ESP32 connection'}
          </p>
        </div>
        <div>{getPumpStatusBadge()}</div>
      </div>

      {/* Real-Time Hardware / Cloud Diagnostic Bar */}
      {(isEsp32Connected || isFirebaseConnected) && activeTelemetry && (
        <div className="bg-slate-900 text-slate-100 p-4 rounded-3xl border border-slate-800 shadow-md">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-emerald-400 animate-pulse" />
              <span className="text-xs font-bold tracking-wider uppercase text-emerald-400">
                {isFirebaseConnected && !isEsp32Connected ? 'Firebase Cloud Live IoT Telemetry' : 'ESP32 Hardware Direct Telemetry'}
              </span>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              {isFirebaseConnected && !isEsp32Connected ? 'Backend: Firebase RTDB Cloud' : 'Port: USB Serial (115200)'}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3 text-xs">
            <div className="bg-slate-800/60 p-2.5 rounded-2xl border border-slate-700/50">
              <span className="text-[10px] text-slate-400 block uppercase font-semibold">Soil ADC / %</span>
              <span className="text-base font-bold text-sky-300">
                {activeTelemetry.soil}% <span className="text-[11px] text-slate-400">({activeTelemetry.soil_raw})</span>
              </span>
            </div>

            <div className="bg-slate-800/60 p-2.5 rounded-2xl border border-slate-700/50">
              <span className="text-[10px] text-slate-400 block uppercase font-semibold">Pump / Relay</span>
              <span className={`text-base font-bold ${activeTelemetry.pump ? 'text-sky-300' : 'text-emerald-300'}`}>
                {activeTelemetry.pump ? 'ON (RUNNING)' : 'OFF (IDLE)'}
              </span>
            </div>

            <div className="bg-slate-800/60 p-2.5 rounded-2xl border border-slate-700/50">
              <span className="text-[10px] text-slate-400 block uppercase font-semibold">Light LDR</span>
              <span className="text-base font-bold text-yellow-300">
                {activeTelemetry.light} <span className="text-[10px] text-slate-400">raw</span>
              </span>
            </div>

            <div className="bg-slate-800/60 p-2.5 rounded-2xl border border-slate-700/50">
              <span className="text-[10px] text-slate-400 block uppercase font-semibold">Tank Level</span>
              <span className="text-base font-bold text-teal-300">
                {activeTelemetry.tank}% <span className="text-[10px] text-slate-400">({activeTelemetry.tank_raw})</span>
              </span>
            </div>
          </div>

          <div className="mt-3 pt-2 border-t border-slate-800 flex items-center justify-between text-xs">
            <span className="text-slate-400">
              Bypass Tank Check (Allow pump when water sensor is dry):
            </span>
            <button
              onClick={onToggleBypassTank}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-full font-bold text-xs transition-colors cursor-pointer ${
                bypassTank ? 'bg-emerald-500 text-white' : 'bg-slate-700 text-slate-300'
              }`}
            >
              {bypassTank ? 'BYPASS ACTIVE' : 'TANK CHECK ENFORCED'}
            </button>
          </div>
        </div>
      )}

      {/* Safety Alert if Tank Empty or Low */}
      {sensorData.waterLevel < 20 && (
        <div className={`p-4 rounded-3xl border-2 shadow-xs flex items-start gap-3 ${
          isTankEmpty || isTankLow
            ? 'bg-rose-50 border-rose-200 text-rose-900'
            : 'bg-amber-50 border-amber-200 text-amber-900'
        }`}>
          <ShieldAlert className={`w-6 h-6 shrink-0 mt-0.5 ${isTankEmpty || isTankLow ? 'text-rose-600' : 'text-amber-600'}`} />
          <div className="space-y-1">
            <h4 className="font-bold text-sm">
              {sensorData.waterLevel <= 0
                ? 'WATER RESERVOIR READS 0% (EMPTY / DRY SENSOR)'
                : 'LOW WATER RESERVOIR (< 20%)'}
            </h4>
            <p className="text-xs leading-relaxed">
              {bypassTank
                ? 'Bypass is ON: the tank check is skipped for both auto and manual watering. Make sure the pump is submerged so it does not run dry.'
                : 'Auto and manual watering are blocked while the tank sensor reads dry (protects the pump from running dry). Refill the tank, or toggle Bypass above to test.'}
            </p>
          </div>
        </div>
      )}

      {/* Auto-watering lockout from firmware (soil stayed dry after repeated cycles) */}
      {activeTelemetry?.auto_lock && (
        <div className="p-4 rounded-3xl bg-rose-50 border-2 border-rose-200 text-rose-900 shadow-xs flex items-start gap-3">
          <ShieldAlert className="w-6 h-6 text-rose-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h4 className="font-bold text-sm">AUTO-WATERING PAUSED BY SAFETY LOCK</h4>
            <p className="text-xs leading-relaxed">
              The soil stayed dry after 3 watering cycles in a row, so the ESP32 stopped auto-watering to prevent flooding.
              Check that the probe is in the soil and the pump tube reaches the pot. It resumes when moisture rises,
              or toggle Smart Auto-Watering off and on.
            </p>
          </div>
        </div>
      )}

      {/* Warning if Soil probe appears disconnected */}
      {isSoilProbeDisconnected && (
        <div className="p-4 rounded-3xl bg-amber-50 border-2 border-amber-200 text-amber-900 shadow-xs flex items-start gap-3">
          <ShieldAlert className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h4 className="font-bold text-sm">SOIL SENSOR: NO MOISTURE DETECTED (0%)</h4>
            <p className="text-xs text-amber-800 leading-relaxed">
              The capacitive soil probe reads 0% — this means it is either <strong>in air</strong>, <strong>in completely dry soil</strong>, or <strong>disconnected</strong>.
              Auto-watering will not trigger until the probe detects actual soil moisture. Insert the probe firmly into moist plant soil.
            </p>
          </div>
        </div>
      )}

      {/* Pump Control Dashboard Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Manual Watering Trigger Card */}
        <div className="bg-white p-5 rounded-3xl border border-slate-100 shadow-2xs space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <Droplet className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-800 text-sm">Manual Irrigation</h3>
                <p className="text-xs text-slate-400">
                  {isEsp32Connected ? 'Send direct hardware pulse to ESP32 Relay' : 'Trigger on-demand watering cycle'}
                </p>
              </div>
            </div>
          </div>

          {/* Duration Selector */}
          <div>
            <label className="text-xs font-semibold text-slate-600 mb-1.5 block">
              Cycle Duration (Hard Limit: 5 seconds max)
            </label>
            <div className="grid grid-cols-3 gap-2">
              {[3, 4, 5].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setSelectedDuration(sec)}
                  className={`py-2 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                    selectedDuration === sec
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-emerald-300'
                  }`}
                >
                  {sec} Seconds
                </button>
              ))}
            </div>
          </div>

          {/* Action Trigger Buttons */}
          <div className="pt-2 flex gap-2">
            <button
              type="button"
              onClick={() => onTriggerManualWater(selectedDuration)}
              disabled={!isConnectedToHardware || pumpState.isPumpRunning || pumpState.status === 'cooldown'}
              className={`flex-1 py-3 px-4 rounded-2xl font-bold text-sm shadow-xs flex items-center justify-center gap-2 transition-all cursor-pointer active:scale-98 ${
                !isConnectedToHardware
                  ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                  : pumpState.isPumpRunning
                  ? 'bg-sky-600 text-white animate-pulse'
                  : pumpState.status === 'cooldown'
                  ? 'bg-amber-100 text-amber-700 cursor-not-allowed'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-200'
              }`}
            >
              <Droplet className="w-4 h-4" />
              <span>
                {!isConnectedToHardware
                  ? 'Connecting to Cloud / ESP32...'
                  : pumpState.isPumpRunning
                  ? `Pump Running (${pumpState.remainingTimeSeconds}s)`
                  : pumpState.status === 'cooldown'
                  ? `Cooldown (${pumpState.remainingTimeSeconds}s)`
                  : `Start Watering (${selectedDuration}s)`}
              </span>
            </button>

            {/* Emergency Stop Button */}
            <button
              type="button"
              onClick={onEmergencyStop}
              className="px-4 py-3 rounded-2xl font-bold text-sm bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 transition-all flex items-center justify-center gap-1.5 cursor-pointer active:scale-98"
              title="Immediately force de-energize the pump relay"
            >
              <StopCircle className="w-4 h-4 text-rose-600" />
              <span>Stop</span>
            </button>
          </div>
        </div>

        {/* Autonomous Watering Automation Card */}
        <div className="bg-white p-5 rounded-3xl border border-slate-100 shadow-2xs space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-2xl bg-sky-50 text-sky-600 flex items-center justify-center">
                <Power className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-slate-800 text-sm">Smart Auto-Watering</h3>
                <p className="text-xs text-slate-400">Autonomous microcontroller regulation</p>
              </div>
            </div>

            {/* Toggle Switch */}
            <button
              type="button"
              onClick={onToggleAutoWatering}
              className={`w-13 h-7 rounded-full p-1 transition-colors cursor-pointer flex items-center ${
                profile.autoWatering ? 'bg-emerald-600 justify-end' : 'bg-slate-300 justify-start'
              }`}
            >
              <div className="w-5 h-5 bg-white rounded-full shadow-xs transition-transform" />
            </button>
          </div>

          <div className="p-3 rounded-2xl bg-slate-50 border border-slate-100 text-xs text-slate-600 leading-relaxed">
            When enabled, the ESP32 automatically energizes the relay whenever capacitive moisture drops below the threshold (detects dry soil) and reservoir water is verified.
          </div>

          {/* Moisture Trigger Threshold Slider */}
          <div>
            <div className="flex justify-between text-xs font-semibold text-slate-700 mb-1">
              <span>Auto-trigger Moisture Threshold</span>
              <span className="text-emerald-700 font-bold">{shownThreshold}%</span>
            </div>
            <input
              type="range"
              min="5"
              max="60"
              value={shownThreshold}
              onChange={(e) => setDraftThreshold(Number(e.target.value))}
              onPointerUp={commitThreshold}
              onKeyUp={commitThreshold}
              onBlur={commitThreshold}
              aria-label="Auto-trigger moisture threshold"
              className="w-full accent-emerald-600 cursor-pointer"
            />
            <div className="flex justify-between text-[10px] text-slate-400 mt-0.5">
              <span>Very Low (5%)</span>
              <span>Half-Dip (15–30%)</span>
              <span>Moist (60%)</span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500 pt-1">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>Current soil reading: <strong>{sensorData.soilMoisture}%</strong></span>
          </div>
        </div>
      </div>

      {/* Safety Architecture Reference Box */}
      <div className="p-4 rounded-3xl bg-emerald-50/70 border border-emerald-200/80 text-xs text-emerald-900 space-y-2">
        <div className="flex items-center gap-2 font-bold text-sm text-emerald-950">
          <ShieldCheck className="w-5 h-5 text-emerald-700" />
          <span>Local Microcontroller Safety Priority Architecture</span>
        </div>
        <p className="leading-relaxed">
          The ESP32 firmware executes local fail-safes regardless of cloud connectivity:
        </p>
        <ul className="list-disc pl-5 space-y-1 text-emerald-800">
          <li><strong>Relay Boot Guard:</strong> The relay is released (OFF) as the very first step at boot to prevent a startup pulse.</li>
          <li><strong>Hard Timer Limit:</strong> Even if connection drops, the pump shuts off after its run time (5 s auto, 15 s max manual).</li>
          <li><strong>Dry-Run Interlock:</strong> Auto-watering needs the tank at 15% or more; any run stops if the tank sensor reads dry.</li>
          <li><strong>Enforced Cooldown:</strong> 20,000 ms rest between auto cycles prevents over-saturation and pump fatigue.</li>
          <li><strong>Flood Lockout:</strong> After 3 auto cycles with no moisture rise, auto-watering pauses until moisture recovers.</li>
          <li><strong>No Command Replay:</strong> Each cloud command runs once, even if the acknowledgement write fails.</li>
        </ul>
      </div>
    </div>
  )
}
