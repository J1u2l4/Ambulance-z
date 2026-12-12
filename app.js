(() => {
  "use strict";
  const PHONE_KEY = "patientPhone";
  const LOCATION_KEY = "ambulance_pickup_location";
  const SUBMITTED_KEY = "ambulance_request_submitted";
  const EMERGENCY_API_URL = "https://ambu-lance.vercel.app/emergency";
  const COUNTDOWN_DURATION = 30000;
  // Browser GPS reports an estimated accuracy radius, not mathematically exact coordinates.
  // Do not save or submit a position unless the reported radius is 10 metres or better.
  const REQUIRED_GPS_ACCURACY_METRES = 10;
  const GPS_RETRY_DELAY_MS = 2500;

  const $ = id => document.getElementById(id);
  let savedLocation = null, savedPhone = null, patientMap = null, marker = null;
  let countdownEnd = Date.now() + COUNTDOWN_DURATION, countdownTimer = null;
  let busy = false, requestLoading = false;

  function toast(message) {
    const el = $("toast"); el.textContent = message; el.classList.remove("hidden");
    clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.add("hidden"), 3500);
  }
  function showScreen(name) {
    $("homeScreen").classList.toggle("hidden", name !== "home");
    $("locationScreen").classList.toggle("hidden", name !== "location");
    if (name === "location" && patientMap) setTimeout(() => patientMap.invalidateSize(), 120);
  }
  function setMessage(message, error = "") {
    $("requestMessage").textContent = message;
    $("requestError").textContent = error;
    $("requestError").classList.toggle("hidden", !error);
  }
  function initMap() {
    if (!savedLocation || !window.L) return;
    $("mapPlaceholder").classList.add("hidden");
    if (!patientMap) {
      patientMap = L.map("patientMap", { zoomControl: true }).setView([savedLocation.latitude, savedLocation.longitude], 16);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }).addTo(patientMap);
    } else patientMap.setView([savedLocation.latitude, savedLocation.longitude], 16);
    if (marker) marker.remove();
    marker = L.marker([savedLocation.latitude, savedLocation.longitude]).addTo(patientMap)
      .bindPopup("Your pickup location").openPopup();
  }
  function updateCoordinates() {
    if (!savedLocation) return;
    $("latitudeText").textContent = `Latitude: ${savedLocation.latitude.toFixed(6)}`;
    $("longitudeText").textContent = `Longitude: ${savedLocation.longitude.toFixed(6)}`;
    $("accuracyText").textContent = `Accuracy: approximately ${savedLocation.accuracy.toFixed(1)} metres`;
    $("phoneLoaded").classList.toggle("hidden", !savedPhone);
  }
  function setBusyState() {
    busy = true;
    $("busyCard").classList.remove("hidden");
    $("countdownCard").classList.add("hidden");
    $("statusLoader").classList.add("hidden");
    setMessage("Another emergency request is currently active. Your request was not submitted.");
    toast("Ambulance busy");
  }

  // Keep watching until the browser supplies a fresh position with <= 10 m reported accuracy.
  // Timeout/position-unavailable errors cause another watch attempt; no coarse or cached fix is used.
  function acquireAccurateLocation(onProgress) {
    return new Promise((resolve, reject) => {
      let watchId = null, retryTimer = null, finished = false;
      const cleanup = () => {
        if (watchId !== null) navigator.geolocation.clearWatch(watchId);
        if (retryTimer !== null) clearTimeout(retryTimer);
      };
      const finish = (error, position) => {
        if (finished) return;
        finished = true; cleanup();
        if (error) reject(error); else resolve(position);
      };
      const retry = message => {
        if (finished || retryTimer !== null) return;
        onProgress(message);
        retryTimer = setTimeout(() => { retryTimer = null; beginWatch(); }, GPS_RETRY_DELAY_MS);
      };
      const beginWatch = () => {
        if (finished) return;
        try {
          watchId = navigator.geolocation.watchPosition(position => {
            const accuracy = position.coords && position.coords.accuracy;
            if (!Number.isFinite(accuracy)) {
              onProgress("GPS accuracy is unavailable. Still waiting for a reliable GPS fix...");
              return;
            }
            if (accuracy > REQUIRED_GPS_ACCURACY_METRES) {
              onProgress(`GPS accuracy is approximately ${Math.round(accuracy)} m. Waiting for ${REQUIRED_GPS_ACCURACY_METRES} m or better. Do not move if possible.`);
              return;
            }
            finish(null, position);
          }, error => {
            if (error.code === 1) {
              finish(new Error("Location permission is denied. Allow location access for this site in your browser settings, then try again."));
              return;
            }
            const reason = error.code === 2 ? "GPS position unavailable" : "GPS timed out";
            retry(`${reason}. Retrying automatically until an accurate location is available...`);
          }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
        } catch (error) {
          retry("The GPS service could not start. Retrying...");
        }
      };
      beginWatch();
    });
  }

  async function loadAndSubmit() {
    $("statusLoader").classList.remove("hidden");
    $("mapPlaceholder").classList.remove("hidden");
    try {
      const storedLocation = localStorage.getItem(LOCATION_KEY);
      const storedPhone = localStorage.getItem(PHONE_KEY);
      const submitted = localStorage.getItem(SUBMITTED_KEY);
      if (!storedLocation) throw new Error("No saved pickup location was found. Return home and submit the request again.");
      if (!storedPhone) throw new Error("No patient phone number was found. Return home and enter your number again.");
      const parsed = JSON.parse(storedLocation);
      if (!Number.isFinite(parsed.latitude) || !Number.isFinite(parsed.longitude) || !Number.isFinite(parsed.accuracy) || parsed.accuracy > REQUIRED_GPS_ACCURACY_METRES) {
        throw new Error("The saved pickup location does not meet the required GPS accuracy. Please acquire your location again.");
      }
      savedLocation = parsed; savedPhone = storedPhone;
      updateCoordinates(); initMap();
      if (submitted === "true") {
        setMessage("Your ambulance request has already been received by the server.");
        $("statusLoader").classList.add("hidden");
        return;
      }
      setMessage("Sending your ambulance request to the server...");
      const response = await fetch(EMERGENCY_API_URL, {
        method: "POST", headers: {"Content-Type":"application/json","Accept":"application/json"},
        body: JSON.stringify({ phone: storedPhone, location: `${parsed.latitude},${parsed.longitude}` })
      });
      const text = await response.text();
      let result = {};
      if (text) { try { result = JSON.parse(text); } catch { result = {message:text}; } }
      if (response.status === 409) { setBusyState(); alert("Ambulance busy\n\nAn ambulance request is already active. Please wait until the current request has been resolved before submitting another request."); return; }
      if (!response.ok) throw new Error(result.message || `Server rejected the request (HTTP ${response.status}).`);
      localStorage.setItem(SUBMITTED_KEY, "true");
      setMessage("Your ambulance request was received by the server. Please remain available by phone.");
    } catch (error) {
      console.error("LOCATION / POST ERROR:", error);
      setMessage("Your request could not be confirmed. Contact emergency services directly if help is urgent.", error.message || "An unexpected error occurred.");
      $("mapPlaceholder").innerHTML = '<strong>Location unavailable</strong>';
    } finally {
      requestLoading = false;
      $("statusLoader").classList.add("hidden");
    }
  }
  function startCountdown() {
    countdownEnd = Date.now() + COUNTDOWN_DURATION;
    clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      const remaining = Math.max(0, countdownEnd - Date.now());
      $("countdownNumber").textContent = (remaining / 1000).toFixed(3) + "s";
      if (remaining <= 0) clearInterval(countdownTimer);
    }, 10);
  }
  async function requestAmbulance() {
    if (requestLoading) return;
    const number = $("phoneInput").value.trim();
    const digitCount = number.replace(/\D/g, "").length;
    if (!number) { toast("Phone number required: Please enter your contact phone number."); return; }
    if (digitCount !== 10) { toast("Invalid phone number: Please enter a valid 10-digit phone number."); return; }
    if (!navigator.geolocation) { toast("This browser does not support location services."); return; }
    const button = $("requestButton");
    requestLoading = true; button.disabled = true;
    $("requestButtonText").textContent = "WAITING FOR ACCURATE GPS...";
    try {
      const position = await acquireAccurateLocation(message => {
        $("requestButtonText").textContent = "WAITING FOR ACCURATE GPS...";
        // Keep the waiting state visible without repeatedly interrupting the user with toasts.
        $("requestButtonText").textContent = message.length > 46 ? "WAITING FOR ACCURATE GPS..." : message;
      });
      const coords = position.coords;
      const location = { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, timestamp: position.timestamp };
      // Only the accepted <=10 m fix is persisted and sent to the backend.
      localStorage.setItem(PHONE_KEY, number);
      localStorage.setItem(LOCATION_KEY, JSON.stringify(location));
      localStorage.removeItem(SUBMITTED_KEY);
      $("phoneInput").value = number;
      savedLocation = location; savedPhone = number; busy = false;
      $("busyCard").classList.add("hidden"); $("countdownCard").classList.remove("hidden");
      showScreen("location"); updateCoordinates(); initMap(); startCountdown();
      await loadAndSubmit();
    } catch (error) {
      console.error("REQUEST PREPARATION ERROR:", error);
      toast("Unable to acquire accurate location: " + (error.message || "Please try again."));
    } finally {
      requestLoading = false;
      button.disabled = false; $("requestButtonText").textContent = "REQUEST AN AMBULANCE";
    }
  }
  async function abortAmbulanceRequest() {
    if (!savedPhone || !savedLocation) { toast("Cannot cancel request: phone number or pickup location is unavailable."); return; }
    if (!confirm("Abort ambulance request?\n\nAre you sure you want to cancel your ambulance request?")) return;
    setMessage("Sending cancellation request to server...");
    try {
      const response = await fetch(EMERGENCY_API_URL, {
        method:"DELETE", headers:{"Content-Type":"application/json","Accept":"application/json"},
        body:JSON.stringify({phone:savedPhone, location:`${savedLocation.latitude},${savedLocation.longitude}`})
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "The server could not cancel your request.");
      localStorage.removeItem(SUBMITTED_KEY);
      setMessage("Your ambulance request has been cancelled.");
      $("requestError").classList.add("hidden");
      toast("The server successfully cancelled your ambulance request.");
    } catch (error) {
      console.error("Cancellation error:", error);
      setMessage("The server could not confirm cancellation. Your request may still be active.", error.message || "An unexpected error occurred.");
      toast("Cancellation failed");
    }
  }

  $("requestButton").addEventListener("click", requestAmbulance);
  $("abortButton").addEventListener("click", abortAmbulanceRequest);
  $("backHomeButton").addEventListener("click", () => { clearInterval(countdownTimer); showScreen("home"); });
})();
