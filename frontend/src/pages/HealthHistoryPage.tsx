import React, { useState } from 'react'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
  Legend,
} from 'recharts'
import {
  Droplet,
  Heart,
  TrendingUp,
  AlertTriangle,
  Clock,
} from 'lucide-react'
import { HistoryPoint, PlantEvent, PlantProfile } from '../types/plant'

interface HealthHistoryPageProps {
  history: HistoryPoint[]
  events: PlantEvent[]
  profile: PlantProfile
}

export const HealthHistoryPage: React.FC<HealthHistoryPageProps> = ({
  history,
  events,
}) => {
  const [activeTab, setActiveTab] = useState<'trends' | 'events'>('trends')

  const avgHealth =
    history.length > 0
      ? (history.reduce((sum, p) => sum + p.healthScore, 0) / history.length).toFixed(1)
      : '--'

  const avgMoisture =
    history.length > 0
      ? (history.reduce((sum, p) => sum + p.moisture, 0) / history.length).toFixed(1)
      : '--'

  const wateringCycles = events.filter((e) => e.type === 'watering').length
  const alertCount = events.filter(
    (e) => e.severity === 'warning' || e.severity === 'critical'
  ).length

  return (
    <div className="space-y-6 pb-20 md:pb-8 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
        <div>
          <h2 className="text-xl font-bold text-slate-800">Health History & Logs</h2>
          <p className="text-xs text-slate-500">
            Live Firebase Cloud analytics, sensor trends, and irrigation audit trail
          </p>
        </div>

        {/* View Switcher Tabs */}
        <div className="flex bg-slate-100 p-1 rounded-2xl gap-1 text-xs font-semibold self-start sm:self-auto">
          <button
            onClick={() => setActiveTab('trends')}
            className={`px-3 py-1.5 rounded-xl transition-all cursor-pointer ${
              activeTab === 'trends' ? 'bg-white text-emerald-700 shadow-2xs' : 'text-slate-600'
            }`}
          >
            Cloud Trends ({history.length})
          </button>
          <button
            onClick={() => setActiveTab('events')}
            className={`px-3 py-1.5 rounded-xl transition-all cursor-pointer ${
              activeTab === 'events' ? 'bg-white text-emerald-700 shadow-2xs' : 'text-slate-600'
            }`}
          >
            Activity & Events ({events.length})
          </button>
        </div>
      </div>

      {/* Live Cloud Stats Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-white p-4 rounded-3xl border border-slate-100 shadow-2xs">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-xs font-medium text-slate-500">Avg Health Score</span>
            <Heart className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-extrabold text-slate-800">
            {avgHealth}
            <span className="text-xs text-slate-400">/100</span>
          </p>
          <p className="text-[11px] text-emerald-600 font-medium mt-1">
            {history.length > 0 ? `Across ${history.length} cloud snapshots` : 'Waiting for cloud data'}
          </p>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-slate-100 shadow-2xs">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-xs font-medium text-slate-500">Irrigation Events</span>
            <Droplet className="w-4 h-4 text-sky-600" />
          </div>
          <p className="text-2xl font-extrabold text-slate-800">
            {wateringCycles} <span className="text-xs text-slate-400">runs</span>
          </p>
          <p className="text-[11px] text-slate-500 font-medium mt-1">Recorded in Firebase</p>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-slate-100 shadow-2xs">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-xs font-medium text-slate-500">Avg Soil Moisture</span>
            <TrendingUp className="w-4 h-4 text-teal-600" />
          </div>
          <p className="text-2xl font-extrabold text-slate-800">
            {avgMoisture}
            <span className="text-xs text-slate-400">%</span>
          </p>
          <p className="text-[11px] text-slate-500 font-medium mt-1">Live sensor average</p>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-slate-100 shadow-2xs">
          <div className="flex items-center justify-between text-slate-400 mb-1">
            <span className="text-xs font-medium text-slate-500">Alerts Logged</span>
            <AlertTriangle className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-2xl font-extrabold text-slate-800">
            {alertCount} <span className="text-xs text-slate-400">alerts</span>
          </p>
          <p className="text-[11px] text-slate-500 font-medium mt-1">Real-time event log</p>
        </div>
      </div>

      {activeTab === 'trends' ? (
        <div className="space-y-6">
          {history.length === 0 ? (
            <div className="bg-white p-8 rounded-3xl border border-slate-100 shadow-2xs text-center text-sm text-slate-500">
              No historical snapshots recorded in Firebase yet. Connect your ESP32 to begin live logging.
            </div>
          ) : (
            <>
              {/* Real-Time Health Score Trend */}
              <div className="bg-white p-5 rounded-3xl border border-slate-100 shadow-2xs">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h3 className="font-bold text-slate-800 text-base">Live Health Score Trend</h3>
                    <p className="text-xs text-slate-500">Composite botanical health score (0–100) from Firebase</p>
                  </div>
                  <span className="text-xs font-semibold bg-emerald-50 text-emerald-700 px-2.5 py-1 rounded-full border border-emerald-200">
                    Firebase RTDB
                  </span>
                </div>

                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={history} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                      <defs>
                        <linearGradient id="healthGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                      <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#ffffff',
                          borderRadius: '16px',
                          border: '1px solid #e2e8f0',
                          boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)',
                          fontSize: '12px',
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="healthScore"
                        name="Health Score"
                        stroke="#059669"
                        strokeWidth={2.5}
                        fill="url(#healthGrad)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Moisture vs Light Combined Chart */}
              <div className="bg-white p-5 rounded-3xl border border-slate-100 shadow-2xs">
                <h3 className="font-bold text-slate-800 text-base mb-1">
                  Live Sensor Correlation (Moisture & Light)
                </h3>
                <p className="text-xs text-slate-500 mb-4">Real-time rolling snapshot window from Firebase</p>

                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={history} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                      <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <YAxis yAxisId="left" domain={[0, 100]} tick={{ fontSize: 11, fill: '#059669' }} />
                      <YAxis yAxisId="right" orientation="right" domain={[0, 4095]} tick={{ fontSize: 11, fill: '#eab308' }} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#ffffff',
                          borderRadius: '16px',
                          border: '1px solid #e2e8f0',
                          boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)',
                          fontSize: '12px',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '10px' }} />
                      <Line
                        yAxisId="left"
                        type="monotone"
                        dataKey="moisture"
                        name="Moisture (%)"
                        stroke="#059669"
                        strokeWidth={2.5}
                        dot={false}
                      />
                      <Line
                        yAxisId="right"
                        type="monotone"
                        dataKey="light"
                        name="Light (LDR)"
                        stroke="#eab308"
                        strokeWidth={2.5}
                        dot={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </>
          )}
        </div>
      ) : (
        /* Event Log & Audit Trail */
        <div className="bg-white rounded-3xl p-5 border border-slate-100 shadow-2xs space-y-3">
          <h3 className="font-bold text-slate-800 text-base mb-2">Cloud Event & Watering Log</h3>
          {events.length === 0 ? (
            <p className="text-xs text-slate-500 py-4 text-center">
              No events logged in Firebase yet.
            </p>
          ) : (
            <div className="space-y-2.5">
              {events.map((evt) => (
                <div
                  key={evt.id}
                  className="flex items-start gap-3 p-3.5 rounded-2xl bg-slate-50 border border-slate-100 text-xs"
                >
                  <div
                    className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                      evt.severity === 'success'
                        ? 'bg-emerald-100 text-emerald-700'
                        : evt.severity === 'warning'
                        ? 'bg-amber-100 text-amber-700'
                        : evt.severity === 'critical'
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-sky-100 text-sky-700'
                    }`}
                  >
                    {evt.type === 'watering' ? (
                      <Droplet className="w-4 h-4" />
                    ) : (
                      <Clock className="w-4 h-4" />
                    )}
                  </div>

                  <div className="flex-1 space-y-0.5">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-800">{evt.title}</span>
                      <span className="text-[10px] text-slate-400">
                        {new Date(evt.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <p className="text-slate-600 leading-relaxed">{evt.description}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
