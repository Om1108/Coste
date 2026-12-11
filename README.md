# Coste
# UrbanFlow 3D 💧

**Municipal Water Supply & House Leak Monitor.** A 3D digital twin that simulates leak detection across six houses, isolates faulty lines and raises repair alerts.

## Features
- Interactive 3D city view of the water network
- Scenarios: Normal Supply, Gradual Leak, Pipe Burst, Multi-Ward Fault
- Gradual leak: closes that house's valve and switches to a bypass line
- Pipe burst: turns off the supply pump automatically
- Rule-based leak score (0–100) and ranked inspection queue
- Live charts and replay with adjustable moving average
- Repair alerts as popups, with optional Twilio SMS

## Sensors Modelled (Simulated)
| Component | Purpose | Score |
|---|---|---|
| MPX5010DP | Differential pressure | 0–35 |
| YF-S201 (x2) | Inlet/outlet flow mismatch | 0–35 |
| MPU6050 / ADXL345 | Pipe vibration | 0–30 |
| ESP32 + 12V DC pump | Control and shutoff | – |

Scores: below 30 Normal, 30–64 Suspicious, 65+ Critical.

## Tech Stack
HTML, CSS, JavaScript, Three.js, Canvas, PowerShell server, Twilio API

## Project Structure
```
├── index.html
├── styles.css
├── serve.ps1
├── .gitignore
└── js/
    ├── app.js
    ├── charts.js
    ├── scene3d.js
    └── simulation.js
```

## How to Run
Requires Windows PowerShell and an internet connection.

```powershell
powershell -ExecutionPolicy Bypass -File .\serve.ps1
```
Open http://127.0.0.1:8766/

## SMS Setup (Optional)
Create `twilio.config.json` in the project root:
```json
{
  "accountSid": "YOUR_ACCOUNT_SID",
  "authToken": "YOUR_AUTH_TOKEN",
  "fromNumber": "YOUR_TWILIO_NUMBER",
  "messagingServiceSid": ""
}
```
Enter a mobile number that can receive SMS in **Gov Helpline Phone**. Never commit this file.

## Note
All sensor readings are simulated. No physical hardware is connected.
