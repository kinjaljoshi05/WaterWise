import { HealthAssessment, PlantEmotion, PlantProfile, SensorData } from '../types/plant'

export function assessPlantHealth(
  sensor: SensorData,
  profile: PlantProfile
): HealthAssessment {
  const paramStatus = {
    moisture: 'optimal' as 'optimal' | 'warning' | 'critical',
    temperature: 'optimal' as 'optimal' | 'warning' | 'critical',
    humidity: 'optimal' as 'optimal' | 'warning' | 'critical',
    light: 'optimal' as 'optimal' | 'warning' | 'critical',
    waterTank: 'optimal' as 'optimal' | 'warning' | 'critical',
  }

  // 1. Soil Moisture
  let moistureScore = 100
  if (sensor.soilMoisture < profile.wateringThreshold) {
    paramStatus.moisture = sensor.soilMoisture < profile.wateringThreshold * 0.5 ? 'critical' : 'warning'
    const diff = profile.wateringThreshold - sensor.soilMoisture
    moistureScore = Math.max(20, 100 - diff * 4)
  } else if (sensor.soilMoisture > profile.preferredMoisture.max + 10) {
    paramStatus.moisture = 'warning'
    moistureScore = Math.max(60, 100 - (sensor.soilMoisture - profile.preferredMoisture.max) * 2)
  } else {
    paramStatus.moisture = 'optimal'
    moistureScore = 100
  }

  // 2. Light (LDR 0-4095)
  let lightScore = 100
  if (sensor.light < profile.preferredLight.min * 0.5) {
    paramStatus.light = 'critical'
    lightScore = 50
  } else if (sensor.light < profile.preferredLight.min) {
    paramStatus.light = 'warning'
    lightScore = 75
  } else if (sensor.light > profile.preferredLight.max + 300) {
    paramStatus.light = 'warning'
    lightScore = 80
  }

  // 3. Water Tank
  if (sensor.waterLevel < 15) {
    paramStatus.waterTank = 'critical'
  } else if (sensor.waterLevel < 25) {
    paramStatus.waterTank = 'warning'
  }

  // Weighted overall score (Soil Moisture + Light)
  const totalScore = Math.round(moistureScore * 0.7 + lightScore * 0.3)

  // Determine Emotion
  let emotion: PlantEmotion = 'happy'
  if (sensor.soilMoisture < profile.wateringThreshold) {
    emotion = 'thirsty'
  } else if (paramStatus.waterTank === 'critical') {
    emotion = 'warning'
  } else if (sensor.light < profile.preferredLight.min * 0.5 || totalScore < 60) {
    emotion = 'sad'
  } else if (paramStatus.waterTank === 'warning') {
    emotion = 'warning'
  } else {
    emotion = 'happy'
  }

  // Status descriptor
  let status: 'Thriving' | 'Good' | 'Needs Attention' | 'Critical' = 'Thriving'
  if (totalScore < 50 || paramStatus.moisture === 'critical') {
    status = 'Critical'
  } else if (totalScore < 70 || paramStatus.waterTank === 'critical') {
    status = 'Needs Attention'
  } else if (totalScore < 85) {
    status = 'Good'
  } else {
    status = 'Thriving'
  }

  // Speech bubble & recommendations
  const recommendations: string[] = []
  let speechBubble = ''

  if (sensor.soilMoisture >= profile.wateringThreshold && emotion === 'happy') {
    speechBubble = `I'm feeling fantastic! Soil moisture is ${sensor.soilMoisture}% (above ${profile.wateringThreshold}% threshold) and light is ${sensor.light}.`
    recommendations.push('Soil moisture and lighting are in healthy range. Pump stays OFF.')
  } else if (sensor.soilMoisture <= 0 && sensor.waterLevel <= 0) {
    emotion = 'warning'
    speechBubble = `Critical: No moisture (0%) and empty reservoir (0%)! Insert soil probe and refill the water tank.`
    recommendations.push('Refill water reservoir tank with fresh water.')
    recommendations.push('Insert soil moisture probe into moist soil or water.')
  } else if (emotion === 'thirsty') {
    speechBubble = `My soil moisture is at ${sensor.soilMoisture}% (below ${profile.wateringThreshold}%). I'm getting thirsty!`
    recommendations.push(`Soil moisture (${sensor.soilMoisture}%) is below target (${profile.wateringThreshold}%).`)
  } else if (emotion === 'warning') {
    speechBubble = `Soil moisture is good (${sensor.soilMoisture}%), but my water tank is low (${sensor.waterLevel}%). Please refill the tank!`
    recommendations.push('Refill the water reservoir tank.')
  } else if (emotion === 'sad') {
    speechBubble = `It's pretty dim here (light level: ${sensor.light}). Could you move me closer to bright indirect light?`
    recommendations.push(`Light intensity (${sensor.light}) is below preferred minimum (${profile.preferredLight.min}).`)
  } else {
    speechBubble = `I'm feeling great! Soil moisture is ${sensor.soilMoisture}% and light is ${sensor.light}.`
    recommendations.push('All active sensors are within target range.')
  }

  const summary = `${profile.name} (${profile.speciesDisplayName}) is currently ${status.toLowerCase()} with a health index of ${totalScore}/100.`

  return {
    score: totalScore,
    emotion,
    status,
    summary,
    speechBubble,
    recommendations,
    parameterStatuses: paramStatus,
  }
}
