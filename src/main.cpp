#include <Arduino.h>
#include <DHT.h>
#include <ArduinoJson.h>
#include <WiFi.h>
#include <Firebase_ESP_Client.h>
#include <Preferences.h>

// RTDB helpers from mobizt library
#include <addons/RTDBHelper.h>

// Cloud Secrets Header
#if __has_include("secrets.h")
  #include "secrets.h"
#else
  #define WIFI_SSID     ""
  #define WIFI_PASSWORD ""
  #define FIREBASE_HOST ""
  #define FIREBASE_AUTH ""
#endif

// =====================================================
// WATERWISE 2.0 - FIRMWARE
// ESP32 + Cloud IoT (Firebase Realtime Database)
// Soil Moisture + Water Level + LDR + DHT11 + Relay Pump
// =====================================================

// ---------- PIN DEFINITIONS ----------
#define SOIL_PIN        34   // Soil Moisture Sensor (ADC1_CH6 - WiFi safe)
#define DHT_PIN          4   // DHT11 Data Pin
#define DHT_TYPE     DHT11   // Sensor Model
#define LDR_PIN         35   // Light Dependent Resistor (ADC1_CH7 - WiFi safe)
#define WATER_PIN       32   // Water Tank Level Sensor (ADC1_CH4 - WiFi safe)

#define RELAY_PIN       26   // Pump Relay Control Pin (GPIO 26)
#define BUZZER_PIN      27   // Audible Buzzer Alarm (GPIO 27)

#define GREEN_LED_PIN   14   // Green LED (Healthy plant status)
#define RED_LED_PIN     13   // Red LED (Alert / Needs water)
#define BUILTIN_LED_PIN  2   // Onboard Blue LED (Telemetry Heartbeat / Pump indicator)

// ---------- RELAY LOGIC ----------
// Standard 5V relay modules: Active-LOW (LOW turns relay ON, High-Z / HIGH turns it OFF).
// Using INPUT (High-Z) for OFF guarantees 5V Active-LOW relay modules do NOT stay latched ON by 3.3V GPIO HIGH.
#define RELAY_ACTIVE_LOW true

// ---------- SENSOR CALIBRATION ----------
#define SOIL_DRY_ADC     3000  // ADC >= this = completely dry soil / air (0% moisture)
#define SOIL_WET_ADC     1600  // ADC <= this = dipped in water / saturated soil (100% moisture)
#define SOIL_OPEN_AIR_ADC 3950 // ADC >= this = probe in open air (auto-watering safety guard)

#define WATER_EMPTY_ADC   150  // Empty tank ADC floor
#define WATER_FULL_ADC   2400  // Full tank ADC ceiling

int readAnalogAveraged(uint8_t pin, uint8_t samples = 5) {
  long sum = 0;
  for (uint8_t i = 0; i < samples; i++) {
    sum += analogRead(pin);
    delay(2);
  }
  return (int)(sum / samples);
}

int calculateSoilMoisture(int raw) {
  if (raw >= SOIL_DRY_ADC) {
    return 0; // Completely dry / air (0% moisture)
  }
  if (raw <= SOIL_WET_ADC) {
    return 100; // Saturated / dipped in water (100% moisture)
  }
  int percent = (int)map(raw, SOIL_DRY_ADC, SOIL_WET_ADC, 0, 100);
  return constrain(percent, 0, 100);
}

int calculateWaterLevel(int raw) {
  if (raw <= WATER_EMPTY_ADC) {
    return 0; // No water / empty reservoir
  }
  if (raw >= WATER_FULL_ADC) {
    return 100;
  }
  int percent = (int)map(raw, WATER_EMPTY_ADC, WATER_FULL_ADC, 0, 100);
  return constrain(percent, 0, 100);
}

// ---------- DEFAULT OPERATION PARAMETERS ----------
int soilThreshold = 15;                 // Very low threshold % (happy & stops pump as soon as probe touches water/moisture)
bool autoWateringEnabled = true;        // Auto watering enabled by default
bool bypassTankProtection = false;      // SAFETY DEFAULT: false — auto-watering blocked when tank empty
unsigned long pumpRunDurationMs = 5000; // 5 seconds max pump run time per cycle
const unsigned long WATERING_COOLDOWN_MS = 20000; // 20s cooldown between auto-watering cycles
const unsigned long WIFI_RETRY_INTERVAL_MS = 30000;
// ponytail: fixed cap; if soil is still dry after this many back-to-back auto cycles the
// sensor or plumbing is suspect, so auto-watering locks out until moisture recovers or AUTO is re-sent.
const uint8_t MAX_AUTO_CYCLES_WITHOUT_RECOVERY = 3;

// ---------- STATE VARIABLES ----------
bool pumpRunning = false;
bool manualPumpActive = false;
bool forceManualRun = false;
bool hasWateredOnce = false;
unsigned long pumpStartTime = 0;        // millis() when the pump turned on (rollover-safe timing)
uint8_t autoCyclesWithoutRecovery = 0;
bool autoLockout = false;
double lastCloudCommandTs = -1;         // last Firebase command timestamp handled (prevents replay)
bool cloudCommandsArmed = false;        // first fetch after boot only acks stale PUMP_ON commands
Preferences prefs;                      // NVS storage so auto/threshold survive resets
unsigned long lastWateringTime = 0;
unsigned long lastTelemetryTime = 0;
unsigned long lastDhtReadTime = 0;
unsigned long lastFirebaseSyncTime = 0;
unsigned long lastWifiRetryTime = 0;

// Latest averaged readings from loop(); telemetry reuses them instead of re-sampling
int lastSoilRaw = 0;
int lastWaterRaw = 0;
int lastLightRaw = 0;

float lastValidTemp = -1.0;
float lastValidHum = -1.0;
bool dhtValid = false;

// Initialize DHT
DHT dht(DHT_PIN, DHT_TYPE);

// ---------- FIREBASE CLOUD OBJECTS ----------
FirebaseData fbdo;
FirebaseAuth fbAuth;
FirebaseConfig fbConfig;
bool firebaseReady = false;

// Forward declarations
void applyRelayPin(bool on);
void handleIncomingSerial();
void executeCommand(const JsonDocument& doc);
void setPump(bool on, bool isManual = false, bool forceRun = false);
void stopPump(bool reachedTarget = false);
bool pumpTimeUp();
void sendTelemetry();
void updateLeds(int soilPercent);
void initWiFiAndFirebase();
void syncFirebaseCloud(int soilPercent, int soilRaw, int lightRaw, int tankPercent, int tankRaw);

// =====================================================
// RELAY HARDWARE DRIVER (Boot-Safe)
// =====================================================
void applyRelayPin(bool on) {
#if RELAY_ACTIVE_LOW
  if (on) {
    digitalWrite(RELAY_PIN, LOW);
    pinMode(RELAY_PIN, OUTPUT);
  } else {
    // High-Z INPUT prevents 5V relay modules from staying ON at 3.3V ESP32 HIGH
    pinMode(RELAY_PIN, INPUT);
  }
#else
  pinMode(RELAY_PIN, OUTPUT);
  digitalWrite(RELAY_PIN, on ? HIGH : LOW);
#endif
}

// =====================================================
// SETUP
// =====================================================
void setup() {
  // CRITICAL FIRST LINE: Force relay OFF before anything else to prevent startup motor pulse
  applyRelayPin(false);
  pumpRunning = false;
  manualPumpActive = false;
  forceManualRun = false;

  Serial.begin(115200);
  Serial.setTimeout(50); // readStringUntil must not stall the pump safety timer (default is 1000ms)

  // Restore user settings so a reset/brownout doesn't silently re-enable auto-watering
  prefs.begin("waterwise", false);
  autoWateringEnabled = prefs.getBool("auto", autoWateringEnabled);
  soilThreshold = prefs.getInt("thresh", soilThreshold);

  // Configure output pins
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(GREEN_LED_PIN, OUTPUT);
  pinMode(RED_LED_PIN, OUTPUT);
  pinMode(BUILTIN_LED_PIN, OUTPUT);

  // Turn off all indicators at startup
  digitalWrite(BUZZER_PIN, LOW);
  digitalWrite(GREEN_LED_PIN, LOW);
  digitalWrite(RED_LED_PIN, LOW);
  digitalWrite(BUILTIN_LED_PIN, LOW);

  // Configure DHT11 pin with internal pullup for reliable bus timing
  pinMode(DHT_PIN, INPUT_PULLUP);
  dht.begin();

  // Brief LED confirmation (100ms flash so user knows ESP32 booted)
  digitalWrite(GREEN_LED_PIN, HIGH);
  digitalWrite(BUILTIN_LED_PIN, HIGH);
  delay(100);
  digitalWrite(GREEN_LED_PIN, LOW);
  digitalWrite(BUILTIN_LED_PIN, LOW);

  // Prime readings so telemetry sent before the first loop() isn't all zeros
  lastSoilRaw = readAnalogAveraged(SOIL_PIN);
  lastWaterRaw = readAnalogAveraged(WATER_PIN);
  lastLightRaw = readAnalogAveraged(LDR_PIN);

  Serial.println("{\"status\":\"BOOT_COMPLETE\",\"version\":\"WaterWise-2.0-Cloud\",\"pump\":false}");

  // Connect to Wi-Fi and initialize Firebase Cloud Backend
  initWiFiAndFirebase();
}

// =====================================================
// MAIN LOOP
// =====================================================
void loop() {
  unsigned long now = millis();

  // 1. Always process incoming serial commands immediately (non-blocking)
  handleIncomingSerial();

  // 2. DHT11 disabled (not installed in hardware)
  dhtValid = false;

  // 3. Read Analog Sensors (averaged to reject ADC noise)
  int soilRaw = readAnalogAveraged(SOIL_PIN);
  int waterRaw = readAnalogAveraged(WATER_PIN);
  int lightRaw = readAnalogAveraged(LDR_PIN);
  lastSoilRaw = soilRaw;
  lastWaterRaw = waterRaw;
  lastLightRaw = lightRaw;

  // Compute normalized percentages using calibrated physical models
  int soilPercent = calculateSoilMoisture(soilRaw);
  int tankPercent = calculateWaterLevel(waterRaw);

  // Detect whether probes are in valid medium
  bool soilProbeValid = (soilRaw < SOIL_OPEN_AIR_ADC);
  bool tankSensorDetectsWater = (waterRaw > WATER_EMPTY_ADC);

  // 4. Autonomous Watering Logic
  //   a) Soil probe must be in soil (not floating in open air >= 3950)
  //   b) Soil moisture must be below threshold (if dipped in water, soilPercent == 100 -> false)
  //   c) Tank must have water (unless bypassTankProtection is enabled)
  //   d) Cooldown must not be active
  bool soilNeedsWater = soilProbeValid && (soilPercent < soilThreshold);
  bool tankHasWater = (tankSensorDetectsWater && (tankPercent >= 15)) || bypassTankProtection;
  bool cooldownActive = hasWateredOnce && (now - lastWateringTime < WATERING_COOLDOWN_MS);

  // Moisture recovered: clear the consecutive-cycle counter and any lockout
  if (soilPercent >= soilThreshold) {
    autoCyclesWithoutRecovery = 0;
    autoLockout = false;
  }

  if (autoWateringEnabled && !autoLockout && !pumpRunning && soilNeedsWater && tankHasWater && !cooldownActive) {
    pumpRunDurationMs = 5000;
    setPump(true, false, false);
  }

  // 5a. Auto-watering STOP IMMEDIATELY when soil moisture reaches threshold!
  if (pumpRunning && !manualPumpActive && (soilPercent >= soilThreshold)) {
    stopPump(true);
  }

  // 5b. Hard Safety Timer Shutdown (for both auto and manual cycles)
  if (pumpRunning && pumpTimeUp()) {
    stopPump();
  }

  // 5c. Hard Dry-Run Safety (when not forced manually and not bypassed)
  if (pumpRunning && !forceManualRun && !tankSensorDetectsWater && !bypassTankProtection) {
    stopPump();
  }

  // 6. Update Purposeful LED Status
  updateLeds(soilPercent);

  // 7. Periodic Telemetry Stream over Serial (every 1000ms)
  if (now - lastTelemetryTime >= 1000) {
    lastTelemetryTime = now;

    if (!pumpRunning) {
      digitalWrite(BUILTIN_LED_PIN, HIGH);
    }
    sendTelemetry();
    if (!pumpRunning) {
      digitalWrite(BUILTIN_LED_PIN, LOW);
    }
  }

  // 8. Cloud Telemetry & Remote Command Synchronization (every 1000ms)
  if (strlen(WIFI_SSID) > 0 && WiFi.status() != WL_CONNECTED) {
    if (now - lastWifiRetryTime >= WIFI_RETRY_INTERVAL_MS) {
      lastWifiRetryTime = now;
      WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    }
  }

  if (now - lastFirebaseSyncTime >= 1000) {
    lastFirebaseSyncTime = now;
    syncFirebaseCloud(soilPercent, soilRaw, lightRaw, tankPercent, waterRaw);
    // Cloud HTTPS calls can block for seconds; re-check the hard timer right after
    if (pumpRunning && pumpTimeUp()) {
      stopPump();
    }
  }

  delay(10);
}

// =====================================================
// PUMP CONTROLLER
// =====================================================
void setPump(bool on, bool isManual, bool forceRun) {
  pumpRunning = on;
  manualPumpActive = on ? isManual : false;
  forceManualRun = on ? forceRun : false;

  if (on) {
    pumpStartTime = millis();
    applyRelayPin(true);
    digitalWrite(BUILTIN_LED_PIN, HIGH);
    digitalWrite(BUZZER_PIN, HIGH);
    delay(40);
    digitalWrite(BUZZER_PIN, LOW);
  } else {
    applyRelayPin(false);
    digitalWrite(BUILTIN_LED_PIN, LOW);
    digitalWrite(BUZZER_PIN, HIGH);
    delay(20);
    digitalWrite(BUZZER_PIN, LOW);
  }
}

bool pumpTimeUp() {
  return millis() - pumpStartTime >= pumpRunDurationMs; // unsigned math survives millis() rollover
}

int pumpRemainingSeconds() {
  if (!pumpRunning || pumpTimeUp()) return 0;
  return (int)((pumpRunDurationMs - (millis() - pumpStartTime)) / 1000) + 1;
}

// Turns the pump off and starts the cooldown. Auto cycles that end without reaching
// the moisture target are counted so a dead sensor can't water forever.
void stopPump(bool reachedTarget) {
  bool wasAutoRun = pumpRunning && !manualPumpActive;
  setPump(false, false, false);
  lastWateringTime = millis();
  hasWateredOnce = true;

  if (wasAutoRun && !reachedTarget && ++autoCyclesWithoutRecovery >= MAX_AUTO_CYCLES_WITHOUT_RECOVERY) {
    autoLockout = true;
    Serial.println("{\"status\":\"AUTO_LOCKOUT\",\"msg\":\"Soil still dry after repeated auto cycles. Check probe and pump tubing, then re-send AUTO.\"}");
  }
}

// =====================================================
// PURPOSEFUL LED LOGIC
// =====================================================
void updateLeds(int soilPercent) {
  if (pumpRunning) {
    bool blink = (millis() / 250) % 2 == 0;
    digitalWrite(GREEN_LED_PIN, blink ? HIGH : LOW);
    digitalWrite(RED_LED_PIN, blink ? LOW : HIGH);
  } else if (soilPercent < soilThreshold) {
    digitalWrite(RED_LED_PIN, HIGH);
    digitalWrite(GREEN_LED_PIN, LOW);
  } else {
    digitalWrite(GREEN_LED_PIN, HIGH);
    digitalWrite(RED_LED_PIN, LOW);
  }
}

// =====================================================
// TELEMETRY OUTPUT (JSON over Serial)
// =====================================================
void sendTelemetry() {
  int soilRaw = lastSoilRaw;
  int lightRaw = lastLightRaw;
  int waterRaw = lastWaterRaw;

  int soilPercent = calculateSoilMoisture(soilRaw);
  int tankPercent = calculateWaterLevel(waterRaw);

  unsigned long now = millis();
  int remainingSeconds = pumpRemainingSeconds();

  int cooldownRemaining = 0;
  if (!pumpRunning && hasWateredOnce && (now - lastWateringTime < WATERING_COOLDOWN_MS)) {
    cooldownRemaining = (int)((WATERING_COOLDOWN_MS - (now - lastWateringTime)) / 1000);
  }

  JsonDocument doc;
  doc["soil"]       = soilPercent;
  doc["soil_raw"]   = soilRaw;
  doc["has_soil"]   = (soilRaw < SOIL_OPEN_AIR_ADC);
  doc["temp"]       = dhtValid ? lastValidTemp : (lastValidTemp > 0 ? lastValidTemp : -1.0);
  doc["hum"]        = dhtValid ? lastValidHum : (lastValidHum > 0 ? lastValidHum : -1.0);
  doc["dht_ok"]     = dhtValid;
  doc["light"]      = lightRaw;
  doc["tank"]       = tankPercent;
  doc["tank_raw"]   = waterRaw;
  doc["has_water"]  = (waterRaw > WATER_EMPTY_ADC);
  doc["pump"]       = pumpRunning;
  doc["auto_w"]     = autoWateringEnabled;
  doc["threshold"]  = soilThreshold;
  doc["rem_time"]   = remainingSeconds;
  doc["cooldown"]   = cooldownRemaining;
  doc["bypass_tank"]= bypassTankProtection;
  doc["auto_lock"]  = autoLockout;
  doc["cloud"]      = firebaseReady && (WiFi.status() == WL_CONNECTED);

  serializeJson(doc, Serial);
  Serial.println();
}

// =====================================================
// SERIAL COMMAND PROCESSOR (From WebSerial or Cloud Bridge)
// =====================================================
void handleIncomingSerial() {
  while (Serial.available() > 0) {
    String line = Serial.readStringUntil('\n');
    line.trim();
    if (line.length() == 0) continue;

    JsonDocument doc;
    DeserializationError error = deserializeJson(doc, line);
    if (!error) {
      executeCommand(doc);
    }
  }
}

void applyAutoWatering(bool enabled) {
  autoWateringEnabled = enabled;
  prefs.putBool("auto", autoWateringEnabled);
  autoLockout = false;
  autoCyclesWithoutRecovery = 0;
  // Turning auto OFF must stop an auto cycle that is already running
  if (!enabled && pumpRunning && !manualPumpActive) {
    stopPump(true);
  }
}

void applyThreshold(int value) {
  soilThreshold = constrain(value, 5, 80);
  prefs.putInt("thresh", soilThreshold);
}

void executeCommand(const JsonDocument& doc) {
  const char* cmd = doc["cmd"] | "";

  if (strcmp(cmd, "PUMP_ON") == 0) {
    // Never extend a run that's already going: repeated PUMP_ON used to reset the timer forever
    if (!pumpRunning) {
      int waterRawNow = readAnalogAveraged(WATER_PIN);
      bool force = doc["force"] | false;
      bool tankOk = (waterRawNow > WATER_EMPTY_ADC) || bypassTankProtection || force;
      if (tankOk) {
        int duration = doc["duration"] | 5;
        duration = constrain(duration, 1, 15);
        pumpRunDurationMs = duration * 1000UL;
        setPump(true, true, force);
      } else {
        Serial.println("{\"status\":\"PUMP_BLOCKED\",\"reason\":\"tank_empty\",\"msg\":\"Tank sensor reads dry. Refill tank or enable Bypass.\"}");
      }
    }
    sendTelemetry();
  }
  else if (strcmp(cmd, "PUMP_OFF") == 0) {
    if (pumpRunning) {
      stopPump(true); // user stop: don't count toward auto lockout
    }
    sendTelemetry();
  }
  else if (strcmp(cmd, "AUTO") == 0) {
    if (!doc["enabled"].isNull()) {
      applyAutoWatering(doc["enabled"].as<bool>());
    }
    sendTelemetry();
  }
  else if (strcmp(cmd, "THRESHOLD") == 0) {
    if (!doc["value"].isNull()) {
      applyThreshold(doc["value"].as<int>());
    }
    sendTelemetry();
  }
  // One command carrying several settings. The cloud channel holds a single command slot,
  // so sending AUTO + THRESHOLD back-to-back over Firebase used to lose the first one.
  else if (strcmp(cmd, "SETTINGS") == 0) {
    if (!doc["auto"].isNull())        applyAutoWatering(doc["auto"].as<bool>());
    if (!doc["threshold"].isNull())   applyThreshold(doc["threshold"].as<int>());
    if (!doc["bypass_tank"].isNull()) bypassTankProtection = doc["bypass_tank"].as<bool>();
    sendTelemetry();
  }
  else if (strcmp(cmd, "BYPASS_TANK") == 0) {
    if (!doc["value"].isNull()) {
      bypassTankProtection = doc["value"].as<bool>();
    }
    sendTelemetry();
  }
  else if (strcmp(cmd, "PING") == 0 || strcmp(cmd, "STATUS") == 0) {
    sendTelemetry();
  }
}

// =====================================================
// FIREBASE CLOUD & WI-FI INITIALIZATION
// =====================================================
void initWiFiAndFirebase() {
  if (strlen(WIFI_SSID) == 0) {
    Serial.println("{\"status\":\"WIFI_OFFLINE\",\"msg\":\"No Wi-Fi credentials in secrets.h. Running in USB/Bridge mode.\"}");
    return;
  }

  Serial.print("{\"status\":\"WIFI_CONNECTING\",\"ssid\":\"");
  Serial.print(WIFI_SSID);
  Serial.println("\"}");

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  // Non-blocking 6-second timeout so ESP32 never hangs without 2.4GHz Wi-Fi
  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - startAttempt < 6000)) {
    delay(250);
  }

  if (strlen(FIREBASE_HOST) > 0) {
    fbConfig.database_url = FIREBASE_HOST;
    fbConfig.signer.test_mode = true;
    Firebase.reconnectNetwork(true);
    fbdo.setBSSLBufferSize(4096, 1024);
    fbdo.setResponseSize(2048);
    Firebase.begin(&fbConfig, &fbAuth);
    firebaseReady = true;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("{\"status\":\"WIFI_CONNECTED\",\"ip\":\"");
    Serial.print(WiFi.localIP());
    Serial.println("\"}");
    if (firebaseReady) {
      Serial.println("{\"status\":\"FIREBASE_CONNECTED\",\"host\":\"" FIREBASE_HOST "\"}");
    }
  } else {
    Serial.println("{\"status\":\"WIFI_TIMEOUT\",\"msg\":\"2.4GHz Wi-Fi not found yet; retrying in background (USB/Bridge active).\"}");
  }
}

// =====================================================
// CLOUD TELEMETRY & OVER-THE-AIR COMMAND SYNC
// =====================================================
void syncFirebaseCloud(int soilPercent, int soilRaw, int lightRaw, int tankPercent, int tankRaw) {
  if (!firebaseReady || (WiFi.status() != WL_CONNECTED)) {
    return;
  }

  unsigned long now = millis();
  int remainingSeconds = pumpRemainingSeconds();

  int cooldownRemaining = 0;
  if (!pumpRunning && hasWateredOnce && (now - lastWateringTime < WATERING_COOLDOWN_MS)) {
    cooldownRemaining = (int)((WATERING_COOLDOWN_MS - (now - lastWateringTime)) / 1000);
  }

  // 1. Check for Remote Commands from Cloud (same handler as USB serial commands)
  if (Firebase.RTDB.getJSON(&fbdo, "/waterwise/commands")) {
    JsonDocument cmdDoc;
    if (fbdo.dataType() == "json" && !deserializeJson(cmdDoc, fbdo.jsonString())) {
      bool isAcked = cmdDoc["ack"] | true;
      if (!isAcked) {
        // Ack first. Even if this write fails (rules/network), the timestamp check below
        // stops the same command re-running every second, which used to keep the pump on.
        Firebase.RTDB.setBool(&fbdo, "/waterwise/commands/ack", true);

        double ts = cmdDoc["timestamp"] | 0.0;
        if (ts != lastCloudCommandTs) {
          lastCloudCommandTs = ts;
          // A PUMP_ON left pending from before a reboot is stale: ack it, don't run it
          bool stalePumpOn = !cloudCommandsArmed && strcmp(cmdDoc["cmd"] | "", "PUMP_ON") == 0;
          if (!stalePumpOn) {
            executeCommand(cmdDoc);
          }
        }
      }
    }
    cloudCommandsArmed = true;
  } else {
    Serial.print("{\"status\":\"FIREBASE_CMD_ERR\",\"msg\":\"");
    Serial.print(fbdo.errorReason());
    Serial.println("\"}");
  }

  // 2. Publish Live Telemetry to Cloud Database
  FirebaseJson telemetryJson;
  telemetryJson.set("soil", soilPercent);
  telemetryJson.set("soil_raw", soilRaw);
  telemetryJson.set("has_soil", (soilRaw < SOIL_OPEN_AIR_ADC));
  telemetryJson.set("temp", dhtValid ? lastValidTemp : (lastValidTemp > 0 ? lastValidTemp : -1.0));
  telemetryJson.set("hum", dhtValid ? lastValidHum : (lastValidHum > 0 ? lastValidHum : -1.0));
  telemetryJson.set("dht_ok", dhtValid);
  telemetryJson.set("light", lightRaw);
  telemetryJson.set("tank", tankPercent);
  telemetryJson.set("tank_raw", tankRaw);
  telemetryJson.set("has_water", (tankRaw > WATER_EMPTY_ADC));
  telemetryJson.set("pump", pumpRunning);
  telemetryJson.set("auto_w", autoWateringEnabled);
  telemetryJson.set("threshold", soilThreshold);
  telemetryJson.set("rem_time", remainingSeconds);
  telemetryJson.set("cooldown", cooldownRemaining);
  telemetryJson.set("bypass_tank", bypassTankProtection);
  telemetryJson.set("auto_lock", autoLockout);
  telemetryJson.set("device_status", "online");
  // Server timestamp lets the dashboard detect a dead/offline ESP32 instead of showing stale "pump ON"
  telemetryJson.set("updatedAt/.sv", "timestamp");

  if (!Firebase.RTDB.updateNode(&fbdo, "/waterwise/telemetry", &telemetryJson)) {
    Serial.print("{\"status\":\"FIREBASE_TEL_ERR\",\"msg\":\"");
    Serial.print(fbdo.errorReason());
    Serial.println("\"}");
  }
}
