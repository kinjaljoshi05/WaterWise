import React from 'react'
import { Sprout, Usb, CheckCircle2, Radio, Cloud, CloudOff } from 'lucide-react'

interface HeaderProps {
  plantName: string
  speciesDisplayName: string
  isEsp32Connected: boolean
  isConnectingSerial: boolean
  onConnectEsp32: () => void
  onDisconnectEsp32: () => void
  isFirebaseConfigured: boolean
  isFirebaseConnected: boolean
  hasLiveHardwareData: boolean
}

export const Header: React.FC<HeaderProps> = ({
  plantName,
  speciesDisplayName,
  isEsp32Connected,
  isConnectingSerial,
  onConnectEsp32,
  onDisconnectEsp32,
  isFirebaseConfigured,
  isFirebaseConnected,
  hasLiveHardwareData,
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

        {/* Cloud & Hardware Status Controls */}
        <div className="flex items-center gap-2 flex-wrap justify-end">
          {/* CLOUD (FIREBASE) BADGE */}
          {isFirebaseConfigured ? (
            <span
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border shadow-xs transition-all ${
                isFirebaseConnected
                  ? 'bg-sky-500 text-white border-sky-400'
                  : 'bg-slate-100 text-slate-600 border-slate-300'
              }`}
              title={
                isFirebaseConnected
                  ? 'Connected to Firebase Realtime Database. Live cloud telemetry & remote control active.'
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
          ) : (
            <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border bg-rose-50 text-rose-700 border-rose-200">
              <CloudOff className="w-3.5 h-3.5" />
              <span>NO FIREBASE ENV</span>
            </span>
          )}

          {/* LIVE HARDWARE TELEMETRY BADGE */}
          <span
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border shadow-xs ${
              hasLiveHardwareData || isEsp32Connected
                ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}
            title={
              hasLiveHardwareData || isEsp32Connected
                ? 'Receiving real sensor telemetry from ESP32.'
                : 'Waiting for ESP32 telemetry over Firebase Cloud or USB Serial.'
            }
          >
            <Radio
              className={`w-3.5 h-3.5 ${
                hasLiveHardwareData || isEsp32Connected ? 'text-emerald-600 animate-pulse' : 'text-amber-500'
              }`}
            />
            <span>{hasLiveHardwareData || isEsp32Connected ? 'ESP32 LIVE' : 'WAITING FOR ESP32'}</span>
          </span>

          {/* USB CONNECT BUTTON */}
          {isEsp32Connected ? (
            <button
              onClick={onDisconnectEsp32}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-emerald-600 text-white shadow-xs hover:bg-emerald-700 transition-all cursor-pointer"
              title="Click to disconnect USB Serial"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>USB LIVE (115200)</span>
            </button>
          ) : (
            <button
              onClick={onConnectEsp32}
              disabled={isConnectingSerial}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-all cursor-pointer disabled:opacity-50"
              title="Connect directly to ESP32 over USB via Web Serial"
            >
              <Usb className="w-3.5 h-3.5" />
              <span>{isConnectingSerial ? 'Connecting...' : 'Connect ESP32 (USB)'}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  )
}
