const STORAGE_KEY_READINGS = "sayac_takip_readings_v1";
const STORAGE_KEY_TARIFFS = "sayac_takip_tariffs_v1";

const DEFAULT_TARIFFS = {
  elektrik: { tier1: 2.07, tier2: 3.11, taxRate: 20 }, // 240 kWh kademe + vergiler
  su: { tier1: 24.50, tier2: 36.80, wasteFee: 6.20, taxRate: 10 }, // 15 m3 kademe + atik su + KDV
  dogalgaz: { price: 8.65, factor: 1.045, taxRate: 20 } // m3 fiyati * duzeltme katsayisi + KDV
};

const META = {
  elektrik: { title: "⚡ Elektrik Sayaç Okuma Ekle", unit: "kWh" },
  su: { title: "💧 Su Sayaç Okuma Ekle", unit: "m³" },
  dogalgaz: { title: "🔥 Doğalgaz Sayaç Okuma Ekle", unit: "m³" }
};

let currentTab = "elektrik";
let readings = JSON.parse(localStorage.getItem(STORAGE_KEY_READINGS)) || {
  elektrik: [],
  su: [],
  dogalgaz: []
};
let tariffs = JSON.parse(localStorage.getItem(STORAGE_KEY_TARIFFS)) || DEFAULT_TARIFFS;

// DOM Elemanları
const tabButtons = document.querySelectorAll(".tab-btn");
const summarySection = document.getElementById("summarySection");
const entrySection = document.getElementById("entrySection");
const historySection = document.getElementById("historySection");
const settingsSection = document.getElementById("settingsSection");

const readingForm = document.getElementById("readingForm");
const readingDateInput = document.getElementById("readingDate");
const meterValueInput = document.getElementById("meterValue");
const readingNoteInput = document.getElementById("readingNote");
const isResetInput = document.getElementById("isReset");
const livePreview = document.getElementById("livePreview");

// Başlangıç tarihi olarak bugünü ata
readingDateInput.valueAsDate = new Date();

// Sekme Geçişleri
tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    tabButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentTab = btn.dataset.tab;

    if (currentTab === "ayarlar") {
      summarySection.classList.add("hidden");
      entrySection.classList.add("hidden");
      historySection.classList.add("hidden");
      settingsSection.classList.remove("hidden");
      loadSettingsForm();
    } else {
      summarySection.classList.remove("hidden");
      entrySection.classList.remove("hidden");
      historySection.classList.remove("hidden");
      settingsSection.classList.add("hidden");
      updateUIForTab();
    }
  });
});

// Tutar Hesaplama Motoru
function calculateCost(type, consumption, days) {
  if (consumption <= 0) return 0;
  const t = tariffs[type];
  const dayCount = days > 0 ? days : 30;

  if (type === "elektrik") {
    // Günlük 8 kWh * gün sayısı kademe sınırı
    const limit = 8 * dayCount;
    let base = 0;
    if (consumption <= limit) {
      base = consumption * t.tier1;
    } else {
      base = limit * t.tier1 + (consumption - limit) * t.tier2;
    }
    return base * (1 + t.taxRate / 100);
  }

  if (type === "su") {
    // Günlük 0.5 m3 * gün sayısı kademe sınırı
    const limit = 0.5 * dayCount;
    let base = 0;
    if (consumption <= limit) {
      base = consumption * t.tier1;
    } else {
      base = limit * t.tier1 + (consumption - limit) * t.tier2;
    }
    const wasteTotal = consumption * t.wasteFee;
    return (base + wasteTotal) * (1 + t.taxRate / 100);
  }

  if (type === "dogalgaz") {
    const correctedM3 = consumption * t.factor;
    const base = correctedM3 * t.price;
    return base * (1 + t.taxRate / 100);
  }

  return 0;
}

// Tarihe göre sıralayıp tüm farkları yeniden hesapla
function getProcessedReadings(type) {
  const list = [...(readings[type] || [])].sort((a, b) => {
    if (a.date === b.date) return a.id - b.id;
    return a.date.localeCompare(b.date);
  });

  return list.map((item, idx) => {
    if (idx === 0 || item.isReset) {
      return {
        ...item,
        consumption: 0,
        days: 0,
        dailyAvg: 0,
        cost: 0,
        isInitial: true
      };
    }

    const prev = list[idx - 1];
    const consumption = Math.max(0, item.value - prev.value);
    const diffTime = Math.abs(new Date(item.date) - new Date(prev.date));
    const days = Math.max(1, Math.round(diffTime / (1000 * 60 * 60 * 24)));
    const dailyAvg = consumption / days;
    const cost = calculateCost(type, consumption, days);

    return {
      ...item,
      consumption,
      days,
      dailyAvg,
      cost,
      isInitial: false
    };
  });
}

// Canlı Önizleme (Kullanıcı endeks girerken)
function updateLivePreview() {
  const val = parseFloat(meterValueInput.value);
  const dateVal = readingDateInput.value;

  if (isNaN(val) || !dateVal || isResetInput.checked) {
    livePreview.classList.add("hidden");
    return;
  }

  const list = getProcessedReadings(currentTab);
  const previousRecords = list.filter((r) => r.date <= dateVal);

  if (previousRecords.length === 0) {
    livePreview.innerHTML = `ℹ️ Bu tarih için ilk kayıt olarak eklenecek (Başlangıç endeksi).`;
    livePreview.classList.remove("hidden");
    return;
  }

  const prev = previousRecords[previousRecords.length - 1];
  if (val < prev.value) {
    livePreview.innerHTML = `⚠️ Girilen endeks (${val}), önceki endeksten (${prev.value}) küçük. Sayaç değiştiyse aşağıdaki kutucuğu işaretleyin.`;
    livePreview.classList.remove("hidden");
    return;
  }

  const consumption = val - prev.value;
  const diffTime = Math.abs(new Date(dateVal) - new Date(prev.date));
  const days = Math.max(1, Math.round(diffTime / (1000 * 60 * 60 * 24)));
  const cost = calculateCost(currentTab, consumption, days);
  const unit = META[currentTab].unit;

  livePreview.innerHTML = `
    <strong>Ön İzleme (${days} günlük):</strong><br/>
    Tüketim: <strong>${consumption.toFixed(2)} ${unit}</strong> (Günlük: ${(consumption / days).toFixed(2)} ${unit})<br/>
    Tahmini Tutar: <strong>${cost.toFixed(2)} ₺</strong>
  `;
  livePreview.classList.remove("hidden");
}

meterValueInput.addEventListener("input", updateLivePreview);
readingDateInput.addEventListener("change", updateLivePreview);
isResetInput.addEventListener("change", updateLivePreview);

// Yeni Okuma Kaydetme
readingForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const date = readingDateInput.value;
  const value = parseFloat(meterValueInput.value);
  const note = readingNoteInput.value.trim();
  const isReset = isResetInput.checked;

  if (!date || isNaN(value)) return;

  readings[currentTab].push({
    id: Date.now(),
    date,
    value,
    note,
    isReset
  });

  saveReadings();
  meterValueInput.value = "";
  readingNoteInput.value = "";
  isResetInput.checked = false;
  livePreview.classList.add("hidden");
  updateUIForTab();
});

function deleteReading(id) {
  if (!confirm("Bu sayaç kaydını silmek istediğinize emin misiniz?")) return;
  readings[currentTab] = readings[currentTab].filter((item) => item.id !== id);
  saveReadings();
  updateUIForTab();
}

function saveReadings() {
  localStorage.setItem(STORAGE_KEY_READINGS, JSON.stringify(readings));
}

function updateUIForTab() {
  const meta = META[currentTab];
  document.getElementById("formTitle").textContent = meta.title;
  document.getElementById("inputUnitLabel").textContent = meta.unit;
  document.getElementById("statUnit").textContent = meta.unit;

  const processed = getProcessedReadings(currentTab);
  document.getElementById("recordCount").textContent = `${processed.length} Kayıt`;

  // Özet kartlarını güncelle (Son tüketim içeren kayıt)
  const validConsumptions = processed.filter((p) => !p.isInitial);
  if (validConsumptions.length > 0) {
    const last = validConsumptions[validConsumptions.length - 1];
    document.getElementById("statLastUsage").textContent = last.consumption.toFixed(2);
    document.getElementById("statLastCost").textContent = `${last.cost.toFixed(2)} ₺`;
    document.getElementById("statDailyAvg").textContent = `Günlük: ${last.dailyAvg.toFixed(2)} ${meta.unit} (${last.days} gün)`;
  } else {
    document.getElementById("statLastUsage").textContent = "0.00";
    document.getElementById("statLastCost").textContent = "0.00 ₺";
    document.getElementById("statDailyAvg").textContent = "Henüz tüketim farkı yok";
  }

  // Geçmiş listesini tersten (en yeni en üstte) çiz
  const historyList = document.getElementById("historyList");
  historyList.innerHTML = "";

  if (processed.length === 0) {
    historyList.innerHTML = `<p class="helper-text">Henüz kayıt girilmemiş. Yukarıdan ilk sayaç endeksini ekleyin.</p>`;
    return;
  }

  [...processed].reverse().forEach((item) => {
    const div = document.createElement("div");
    div.className = "history-item";
    div.innerHTML = `
      <div class="history-top">
        <span class="history-date">📅 ${item.date.split("-").reverse().join(".")}</span>
        <span class="history-cost">${item.isInitial ? "Başlangıç Endeksi" : item.cost.toFixed(2) + " ₺"}</span>
      </div>
      <div class="history-details">
        <span>Endeks: <strong>${item.value} ${meta.unit}</strong></span>
        <span>${item.isInitial ? "İlk Kayıt" : `Tüketim: +${item.consumption.toFixed(2)} ${meta.unit} (${item.days} gün)`}</span>
      </div>
      ${!item.isInitial ? `<div class="history-details"><span>Günlük Ort: ${item.dailyAvg.toFixed(2)} ${meta.unit}/gün</span></div>` : ""}
      ${item.note ? `<div class="history-note">📝 ${item.note}</div>` : ""}
      <button class="btn-delete" onclick="deleteReading(${item.id})">Sil</button>
    `;
    historyList.appendChild(div);
  });
}

// Tarife Ayarları Yönetimi
function loadSettingsForm() {
  document.getElementById("elecTier1").value = tariffs.elektrik.tier1;
  document.getElementById("elecTier2").value = tariffs.elektrik.tier2;
  document.getElementById("elecTax").value = tariffs.elektrik.taxRate;

  document.getElementById("waterTier1").value = tariffs.su.tier1;
  document.getElementById("waterTier2").value = tariffs.su.tier2;
  document.getElementById("waterWaste").value = tariffs.su.wasteFee;
  document.getElementById("waterTax").value = tariffs.su.taxRate;

  document.getElementById("gasPrice").value = tariffs.dogalgaz.price;
  document.getElementById("gasFactor").value = tariffs.dogalgaz.factor;
  document.getElementById("gasTax").value = tariffs.dogalgaz.taxRate;
}

document.getElementById("settingsForm").addEventListener("submit", (e) => {
  e.preventDefault();
  tariffs = {
    elektrik: {
      tier1: parseFloat(document.getElementById("elecTier1").value),
      tier2: parseFloat(document.getElementById("elecTier2").value),
      taxRate: parseFloat(document.getElementById("elecTax").value)
    },
    su: {
      tier1: parseFloat(document.getElementById("waterTier1").value),
      tier2: parseFloat(document.getElementById("waterTier2").value),
      wasteFee: parseFloat(document.getElementById("waterWaste").value),
      taxRate: parseFloat(document.getElementById("waterTax").value)
    },
    dogalgaz: {
      price: parseFloat(document.getElementById("gasPrice").value),
      factor: parseFloat(document.getElementById("gasFactor").value),
      taxRate: parseFloat(document.getElementById("gasTax").value)
    }
  };
  localStorage.setItem(STORAGE_KEY_TARIFFS, JSON.stringify(tariffs));
  alert("Birim fiyatlar kaydedildi ve tüm geçmiş hesaplamalar güncellendi.");
});

// Excel (XLSX) Dışa Aktarma
document.getElementById("btnExportExcel").addEventListener("click", () => {
  const wb = XLSX.utils.book_new();
  ["elektrik", "su", "dogalgaz"].forEach((type) => {
    const data = getProcessedReadings(type).map((r) => ({
      Tarih: r.date,
      Endeks: r.value,
      Birim: META[type].unit,
      Gun_Sayisi: r.days,
      Tuketim: Number(r.consumption.toFixed(3)),
      Gunluk_Ortalama: Number(r.dailyAvg.toFixed(3)),
      Tahmini_Tutar_TL: Number(r.cost.toFixed(2)),
      Not: r.note || ""
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(wb, ws, type.toUpperCase());
  });
  XLSX.writeFile(wb, `Sayac_Tuketim_Raporu_${new Date().toISOString().slice(0, 10)}.xlsx`);
});

// JSON Yedekleme ve Geri Yükleme
document.getElementById("btnExportJson").addEventListener("click", () => {
  const backup = { readings, tariffs, exportDate: new Date().toISOString() };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `sayac_yedek_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
});

document.getElementById("importJsonInput").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const parsed = JSON.parse(event.target.result);
      if (parsed.readings) readings = parsed.readings;
      if (parsed.tariffs) tariffs = parsed.tariffs;
      saveReadings();
      localStorage.setItem(STORAGE_KEY_TARIFFS, JSON.stringify(tariffs));
      updateUIForTab();
      alert("Yedek başarıyla yüklendi.");
    } catch {
      alert("Geçersiz yedek dosyası.");
    }
  };
  reader.readAsText(file);
});

// İlk açılış render
updateUIForTab();
