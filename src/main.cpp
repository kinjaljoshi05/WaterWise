#include <Arduino.h>
#include <DHT.h>
#include <ArduinoJson.h>
#include <WiFi.h>
#include <Firebase_ESP_Client.h>

// Token and RTDB helpers from mobizt library
#include <addons/TokenHelper.h>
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
// DHT11 + Soil Moisture + LDR + Water Level + Relay Pump
// Clean JSON Telemetry + Over-The-Air Cloud Remote Control
// =====================================================

// ---------- PIN DEFINITIONS ----------
#define SOIL_PIN        34   // Capacitive Soil Moisture Sensor (ADC1_CH6 - WiFi safe)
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
// Standard 5V relay modules: Active-LOW (LOW turns relay ON, HIGH turns it OFF)
#define RELAY_ACTIVE_LOW true

#if RELAY_ACTIVE_LOW
  #define RELAY_ON  LOW
  #define RELAY_OFF HIGH
#else
  #define RELAY_ON  HIGH
  #define RELAY_OFF LOW
#endif

// ---------- SENSOR CALIBRATION ----------
#define SOIL_DRY_ADC     2750  // ADC reading above this = completely dry soil / air (0% moisture)
#define SOIL_WET_ADC     1350  // ADC reading below this = saturated soil (100% moisture)
#define SOIL_DISCONN_ADC  500  // ADC below this = disconnected/invalid sensor reading (treated as 0%)

#define WATER_EMPTY_ADC   150  // Empty tank ADC floor
#define WATER_FULL_ADC   2400  // Full tank ADC ceiling

int calculateSoilMoisture(int raw) {
  if (raw < SOIL_DISCONN_ADC || raw > 4050) {
    return 0; // Sensor disconnected, floating, or open air
  }
  if (raw >= SOIL_DRY_ADC) {
    return 0; // Completely dry / air (no moisture)
  }
  if (raw <= SOIL_WET_ADC) {
    return 100; // Saturated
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
int soilThreshold = 30;                 // Moisture % threshold (below this = dry/needs water)
bool autoWateringEnabled = true;        // Auto watering enabled by default
bool bypassTankProtection = false;      // SAFETY DEFAULT: false — pump blocked when tank is empty
unsigned long pumpRunDurationMs = 5000; // 5 seconds pump run time
const unsigned long WATERING_COOLDOWN_MS = 20000; // 20s cooldown between auto-watering cycles

// ---------- STATE VARIABLES ----------
bool pumpRunning = false;
unsigned long pumpEndTime = 0;
unsigned long lastWateringTime = 0;
unsigned long lastTelemetryTime = 0;
unsigned long lastDhtReadTime = 0;
unsigned long lastFirebaseSyncTime = 0;

float lastValidTemp = -1.0;
float lastValidHum = -1.0;
bool dhtValid = false;

// Initialize DHT
DHT dht(DHT_PIN, DHT_TYPE);

// ---------- FIREBASE CLOUD OBJECTS ----------
FirebaseData fbdoTelemetry;
FirebaseData fbdoCommands;
FirebaseAuth fbAuth;
FirebaseConfig fbConfig;
bool firebaseReady = false;

// Forward declarations
void handleIncomingSerial();
void executeCommand(const JsonDocument& doc);
void setPump(bool on);
void sendTelemetry();
void updateLeds(int soilPercent);
void initWiFiAndFirebase();
void syncFirebaseCloud(int soilPercent, int soilRaw, int lightRaw, int tankPercent, int tankRaw);

// =====================================================
// SETUP
// =====================================================
void setup() {
  Serial.begin(115200);

  // Configure output pins
  pinMode(RELAY_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(GREEN_LED_PIN, OUTPUT);
  pinMode(RED_LED_PIN, OUTPUT);
  pinMode(BUILTIN_LED_PIN, OUTPUT);

  // CRITICAL REQUIREMENT: Pump MUST be explicitly STOPPED at startup!
  digitalWrite(RELAY_PIN, RELAY_OFF);
  pumpRunning = false;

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

  // 2. Read DHT11 sensor periodically (min 2.5 seconds interval)
  if (now - lastDhtReadTime >= 2500 || lastDhtReadTime == 0) {
    lastDhtReadTime = now;
    float h = dht.readHumidity();
    float t = dht.readTemperature();

    if (!isnan(h) && !isnan(t) && h > 0.0 && t > 0.0) {
      lastValidHum = h;
      lastValidTemp = t;
      dhtValid = true;
    } else {
      dhtValid = false;
    }
  }

  // 3. Read Analog Sensors
  int soilRaw = analogRead(SOIL_PIN);
  int waterRaw = analogRead(WATER_PIN);
  int lightRaw = analogRead(LDR_PIN);

  // Compute normalized percentages using calibrated physical models
  int soilPercent = calculateSoilMoisture(soilRaw);
  int tankPercent = calculateWaterLevel(waterRaw);

  // Detect whether sensors are physically connected / in valid medium
  bool soilProbeValid = (soilRaw >= SOIL_DISCONN_ADC && soilRaw < 4050);
  bool tankSensorDetectsWater = (waterRaw > WATER_EMPTY_ADC);

  // 4. Autonomous Watering Logic
  // SAFETY RULES:
  //   a) Soil probe must be physically in soil (not floating in air)
  //   b) Soil moisture must be below threshold (plant actually needs water)
  //   c) Tank must have water — bypass only skips the 15% minimum, NOT a completely empty tank (0%)
  //   d) Cooldown must not be active
  bool soilNeedsWater = soilProbeValid && (soilPercent < soilThreshold);
  bool tankHasWater = tankSensorDetectsWater && (bypassTankProtection || (tankPercent >= 15));
  bool cooldownActive = (now - lastWateringTime < WATERING_COOLDOWN_MS);

  if (autoWateringEnabled && !pumpRunning && soilNeedsWater && tankHasWater && !cooldownActive) {
    setPump(true);
    pumpEndTime = now + pumpRunDurationMs;
  }

  // 5. Automatic Pump Shutdown Timer
  if (pumpRunning && (now >= pumpEndTime)) {
    setPump(false);
    lastWateringTime = now;
  }

  // 5b. HARD SAFETY: If pump is running but tank just went empty, kill pump immediately
  if (pumpRunning && !tankSensorDetectsWater && !bypassTankProtection) {
    setPump(false);
    lastWateringTime = now;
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

  // 8. Cloud Telemetry & Remote Command Synchronization (every 2500ms)
  if (now - lastFirebaseSyncTime >= 2500) {
    lastFirebaseSyncTime = now;
    syncFirebaseCloud(soilPercent, soilRaw, lightRaw, tankPercent, waterRaw);
  }

  delay(10);
}

// =====================================================
// PUMP CONTROLLER
// =====================================================
void setPump(bool on) {
  pumpRunning = on;
  if (on) {
    digitalWrite(RELAY_PIN, RELAY_ON);
    digitalWrite(BUILTIN_LED_PIN, HIGH);
    // Short audible notification click
    digitalWrite(BUZZER_PIN, HIGH);
    delay(40);
    digitalWrite(BUZZER_PIN, LOW);
  } else {
    digitalWrite(RELAY_PIN, RELAY_OFF);
    digitalWrite(BUILTIN_LED_PIN, LOW);
    // Short stop click
    digitalWrite(BUZZER_PIN, HIGH);
    delay(20);
    digitalWrite(BUZZER_PIN, LOW);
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
  int soilRaw = analogRead(SOIL_PIN);
  int lightRaw = analogRead(LDR_PIN);
  int waterRaw = analogRead(WATER_PIN);

  int soilPercent = calculateSoilMoisture(soilRaw);
  int tankPercent = calculateWaterLevel(waterRaw);

  unsigned long now = millis();
  int remainingSeconds = 0;
  if (pumpRunning && pumpEndTime > now) {
    remainingSeconds = (int)((pumpEndTime - now) / 1000) + 1;
  }

  int cooldownRemaining = 0;
  if (!pumpRunning && (now - lastWateringTime < WATERING_COOLDOWN_MS)) {
    cooldownRemaining = (int)((WATERING_COOLDOWN_MS - (now - lastWateringTime)) / 1000);
  }

  JsonDocument doc;
  doc["soil"]       = soilPercent;
  doc["soil_raw"]   = soilRaw;
  doc["has_soil"]   = (soilPercent > 0);
  doc["temp"]       = dhtValid ? lastValidTemp : (lastValidTemp > 0 ? lastValidTemp : -1.0);
  doc["hum"]        = dhtValid ? lastValidHum : (lastValidHum > 0 ? lastValidHum : -1.0);
  doc["dht_ok"]     = dhtValid;
  doc["light"]      = lightRaw;
  doc["tank"]       = tankPercent;
  doc["tank_raw"]   = waterRaw;
  doc["has_water"]  = (tankPercent > 0);
  doc["pump"]       = pumpRunning;
  doc["auto_w"]     = autoWateringEnabled;
  doc["threshold"]  = soilThreshold;
  doc["rem_time"]   = remainingSeconds;
  doc["cooldown"]   = cooldownRemaining;
  doc["bypass_tank"]= bypassTankProtection;
  doc["cloud"]      = firebaseReady && (WiFi.status() == WL_CONNECTED);

  serializeJson(doc, Serial);
  Serial.println();
}

// =====================================================
// SERIAL COMMAND PROCESSOR (From Frontend WebSerial)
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

void executeCommand(const JsonDocument& doc) {
  const char* cmd = doc["cmd"] | "";

  if (strcmp(cmd, "PUMP_ON") == 0) {
    int waterRawNow = analogRead(WATER_PIN);
    bool tankOk = (waterRawNow > WATER_EMPTY_ADC) || bypassTankProtection;
    if (tankOk) {
      int duration = doc["duration"] | 5;
      duration = constrain(duration, 1, 15);
      pumpRunDurationMs = duration * 1000UL;
      setPump(true);
      pumpEndTime = millis() + pumpRunDurationMs;
    }
    sendTelemetry();
  }
  else if (strcmp(cmd, "PUMP_OFF") == 0) {
    setPump(false);
    lastWateringTime = millis();
    sendTelemetry();
  }
  else if (strcmp(cmd, "AUTO") == 0) {
    if (!doc["enabled"].isNull()) {
      autoWateringEnabled = doc["enabled"].as<bool>();
    }
    sendTelemetry();
  }
  else if (strcmp(cmd, "THRESHOLD") == 0) {
    if (!doc["value"].isNull()) {
      soilThreshold = constrain(doc["value"].as<int>(), 5, 80);
    }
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
    Serial.println("{\"status\":\"WIFI_OFFLINE\",\"msg\":\"No Wi-Fi credentials in secrets.h. Running in offline mode.\"}");
    return;
  }

  Serial.print("{\"status\":\"WIFI_CONNECTING\",\"ssid\":\"");
  Serial.print(WIFI_SSID);
  Serial.println("\"}");

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  // Quick 6-second non-blocking timeout so ESP32 doesn't freeze without Wi-Fi
  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - startAttempt < 6000)) {
    delay(250);
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("{\"status\":\"WIFI_CONNECTED\",\"ip\":\"");
    Serial.print(WiFi.localIP());
    Serial.println("\"}");

    if (strlen(FIREBASE_HOST) > 0 && strlen(FIREBASE_AUTH) > 0) {
      fbConfig.api_key = FIREBASE_AUTH;
      fbConfig.database_url = FIREBASE_HOST;

      Firebase.reconnectWiFi(true);
      fbdoTelemetry.setResponseSize(1024);
      fbdoCommands.setResponseSize(1024);

      Firebase.begin(&fbConfig, &fbAuth);
      firebaseReady = true;
      Serial.println("{\"status\":\"FIREBASE_CONNECTED\",\"host\":\"" FIREBASE_HOST "\"}");
    } else {
      Serial.println("{\"status\":\"FIREBASE_SKIPPED\",\"msg\":\"Firebase host or auth key empty in secrets.h.\"}");
    }
  } else {
    Serial.println("{\"status\":\"WIFI_TIMEOUT\",\"msg\":\"Could not reach Wi-Fi AP. Operating in offline/USB mode.\"}");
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
  int remainingSeconds = 0;
  if (pumpRunning && pumpEndTime > now) {
    remainingSeconds = (int)((pumpEndTime - now) / 1000) + 1;
  }

  int cooldownRemaining = 0;
  if (!pumpRunning && (now - lastWateringTime < WATERING_COOLDOWN_MS)) {
    cooldownRemaining = (int)((WATERING_COOLDOWN_MS - (now - lastWateringTime)) / 1000);
  }

  // 1. Check for Remote Commands from Cloud
  if (Firebase.RTDB.getJSON(&fbdoCommands, "/waterwise/commands")) {
    if (fbdoCommands.dataType() == "json") {
      FirebaseJson &json = fbdoCommands.jsonObject();
      FirebaseJsonData jsonData;

      json.get(jsonData, "ack");
      bool isAcked = jsonData.boolValue;

      if (!isAcked) {
        json.get(jsonData, "cmd");
        String cmd = jsonData.stringValue;

        if (cmd == "PUMP_ON") {
          int waterRawNow = analogRead(WATER_PIN);
          bool tankOk = (waterRawNow > WATER_EMPTY_ADC) || bypassTankProtection;
          if (tankOk) {
            json.get(jsonData, "duration");
            int duration = jsonData.intValue;
            if (duration <= 0) duration = 5;
            duration = constrain(duration, 1, 15);
            pumpRunDurationMs = duration * 1000UL;
            setPump(true);
            pumpEndTime = millis() + pumpRunDurationMs;
          }
        }
        else if (cmd == "PUMP_OFF") {
          setPump(false);
          lastWateringTime = millis();
        }
        else if (cmd == "AUTO") {
          json.get(jsonData, "enabled");
          autoWateringEnabled = jsonData.boolValue;
        }
        else if (cmd == "THRESHOLD") {
          json.get(jsonData, "value");
          soilThreshold = constrain(jsonData.intValue, 5, 80);
        }
        else if (cmd == "BYPASS_TANK") {
          json.get(jsonData, "value");
          bypassTankProtection = jsonData.boolValue;
        }

        // Mark command as acknowledged in Firebase
        Firebase.RTDB.setBool(&fbdoCommands, "/waterwise/commands/ack", true);
        sendTelemetry();
      }
    }
  }

  // 2. Publish Live Telemetry to Cloud Database
  FirebaseJson telemetryJson;
  telemetryJson.set("soil", soilPercent);
  telemetryJson.set("soil_raw", soilRaw);
  telemetryJson.set("has_soil", (soilPercent > 0));
  telemetryJson.set("temp", dhtValid ? lastValidTemp : (lastValidTemp > 0 ? lastValidTemp : -1.0));
  telemetryJson.set("hum", dhtValid ? lastValidHum : (lastValidHum > 0 ? lastValidHum : -1.0));
  telemetryJson.set("dht_ok", dhtValid);
  telemetryJson.set("light", lightRaw);
  telemetryJson.set("tank", tankPercent);
  telemetryJson.set("tank_raw", tankRaw);
  telemetryJson.set("has_water", (tankPercent > 0));
  telemetryJson.set("pump", pumpRunning);
  telemetryJson.set("auto_w", autoWateringEnabled);
  telemetryJson.set("threshold", soilThreshold);
  telemetryJson.set("rem_time", remainingSeconds);
  telemetryJson.set("cooldown", cooldownRemaining);
  telemetryJson.set("bypass_tank", bypassTankProtection);
  telemetryJson.set("device_status", "online");

  Firebase.RTDB.updateNode(&fbdoTelemetry, "/waterwise/telemetry", &telemetryJson);
}
