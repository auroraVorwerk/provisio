/*
 * Statistik als echte PDF-Datei (Beta 1.10.4)
 *
 * Als Home-Bildschirm-App ignoriert iOS window.print() – es erschien nur
 * „gespeichert“, aber kein Druck- oder Teilen-Fenster. Deshalb baut die App
 * das Blatt jetzt selbst als PDF (jsPDF, liegt in vendor/, funktioniert offline)
 * und gibt es über das Teilen-Menü weiter: „In Dateien sichern“, AirDrop,
 * Mail, Drucken … Ohne Teilen-Menü (z. B. am PC) wird die Datei geladen.
 *
 * Gezeichnet wird aus derselben Tabelle wie der Druck (druckTabelleAufbereiten),
 * im selben Look: dunkles Blatt, farbige Spaltenköpfe als Pillen, Häkchen und
 * Summen in der Farbe ihrer Spalte, ✕ für „angesprochen, nichts bekommen“.
 */
(function () {
  "use strict";
  if (typeof statTabelleFuer !== "function" || typeof druckTabelleAufbereiten !== "function") return;

  /* ---------- jsPDF bei Bedarf laden ---------- */
  let laedt = null;
  function jspdfLaden() {
    if (window.jspdf && window.jspdf.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
    if (laedt) return laedt;
    laedt = new Promise((ok, nein) => {
      const s = document.createElement("script");
      s.src = new URL("vendor/jspdf.umd.min.js", document.baseURI).href;
      s.onload = () => (window.jspdf && window.jspdf.jsPDF ? ok(window.jspdf.jsPDF) : nein(new Error("PDF-Baustein fehlt")));
      s.onerror = () => {
        laedt = null;
        nein(new Error("Der PDF-Baustein konnte nicht geladen werden."));
      };
      document.head.appendChild(s);
    });
    return laedt;
  }

  /* ---------- Farben ---------- */
  function rgb(c) {
    c = String(c || "").trim();
    let m = /^#([0-9a-f]{3})$/i.exec(c);
    if (m) return m[1].split("").map((x) => parseInt(x + x, 16));
    m = /^#([0-9a-f]{6})$/i.exec(c);
    if (m) return [0, 2, 4].map((i) => parseInt(m[1].substr(i, 2), 16));
    m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(c);
    if (m) return [+m[1], +m[2], +m[3]];
    return [59, 155, 240];
  }
  const mische = (a, b, anteil) => a.map((x, i) => Math.round(x * anteil + b[i] * (1 - anteil)));
  const BLATT = [8, 18, 31],
    ZEILE0 = [15, 28, 45],
    ZEILE1 = [18, 34, 54],
    LINIE = [27, 43, 66],
    HELL = [238, 243, 248],
    GRAU = [159, 178, 200],
    BLAU = [59, 155, 240];

  /* Nur Zeichen, die die eingebaute PDF-Schrift kennt (Latin-1 plus € – „ “ ·) */
  const sauber = (t) =>
    String(t || "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[^ -~ -ÿ€–—„“”‚‘’…•]/g, "?");

  /* ---------- Tabelle lesen ---------- */
  function lesen(html) {
    const t = document.createElement("table");
    t.innerHTML = html;
    const kopf = [...t.querySelectorAll("thead tr")];
    const grpZeile = kopf.find((r) => r.classList.contains("grp"));
    const spZeile = kopf.find((r) => !r.classList.contains("grp"));
    const spalten = [...spZeile.children].map((th) => {
      const k = th.classList;
      const text = sauber(th.textContent);
      if (k.contains("dsluecke")) return { typ: "luecke" };
      if (k.contains("col-time")) return { typ: "zeit", text };
      if (k.contains("col-name")) return { typ: "name", text };
      if (k.contains("vh")) {
        const p = th.querySelector(".dspill");
        const farbe = (p && p.style.getPropertyValue("--pc")) || th.style.background || th.style.backgroundColor;
        return { typ: "farbe", text, farbe: rgb(farbe) };
      }
      if (k.contains("col-alt")) return { typ: "alt", text };
      return { typ: "zahl", text };
    });
    const gruppen = [];
    if (grpZeile) {
      let i = 0;
      [...grpZeile.children].forEach((th) => {
        const n = th.colSpan || 1;
        const text = sauber(th.textContent);
        if (text && !th.classList.contains("dsluecke")) gruppen.push({ von: i, bis: i + n - 1, text });
        i += n;
      });
    }
    const zeilen = [];
    t.querySelectorAll("tbody tr").forEach((tr) => {
      if (tr.classList.contains("dayrow")) return zeilen.push({ art: "tag", text: sauber(tr.textContent) });
      const art = tr.classList.contains("sum") ? "summe" : "eintrag";
      const zellen = [];
      [...tr.children].forEach((td) => {
        const n = td.colSpan || 1;
        const k = td.classList;
        const pille = td.querySelector(".dspill");
        let z;
        if (k.contains("tick") || (k.contains("dssumme") && pille)) {
          const farbe = rgb((pille && pille.style.getPropertyValue("--pc")) || td.style.color || td.style.getPropertyValue("--tc"));
          const text = sauber((pille || td).textContent);
          z = { art: k.contains("nein") ? "nein" : text === "✓" || text === "?" ? "haken" : "wert", text, farbe };
        } else if (k.contains("name")) {
          const klein = td.querySelector("small");
          const zusatz = klein ? sauber(klein.textContent) : "";
          const kopie = td.cloneNode(true);
          kopie.querySelectorAll("small").forEach((s) => s.remove());
          z = { art: "name", text: sauber(kopie.textContent), zusatz };
        } else z = { art: "text", text: k.contains("off") ? "" : sauber(td.textContent) };
        zellen.push(z);
        for (let i = 1; i < n; i++) zellen.push({ art: "text", text: "" });
      });
      zeilen.push({ art, zellen });
    });
    return { spalten, gruppen, zeilen };
  }

  /* ---------- Zeichnen ---------- */
  const BREITE = { zeit: 58, name: 172, luecke: 9, farbe: 24, alt: 66, zahl: 62 };
  const SCHRIFT = 1.3; // Schrift größer als die Spaltenbreite allein ergäbe – besser lesbar

  function zeichnen(JsPDF, daten, titel, zeitraum) {
    const doc = new JsPDF({ orientation: "landscape", unit: "pt", format: "a4", compress: true });
    const W = doc.internal.pageSize.getWidth(),
      H = doc.internal.pageSize.getHeight();
    const RAND = 26;
    const { spalten, gruppen, zeilen } = daten;
    const roh = spalten.map((s) => BREITE[s.typ] || 40);
    const summe = roh.reduce((a, b) => a + b, 0);
    const f = Math.min(1.6, (W - 2 * RAND) / summe); // Maßstab: ganze Blattbreite
    const breiten = roh.map((b) => b * f);
    const xs = [];
    breiten.reduce((x, b, i) => ((xs[i] = x), x + b), RAND);
    const tabBreite = breiten.reduce((a, b) => a + b, 0);

    const fs = (n) => n * f; // Schriftgrößen wachsen mit
    const farbe = (a) => doc.setFillColor(a[0], a[1], a[2]);
    const stift = (a) => doc.setDrawColor(a[0], a[1], a[2]);
    const tinte = (a) => doc.setTextColor(a[0], a[1], a[2]);
    const schrift = (gr, fett) => {
      doc.setFont("helvetica", fett ? "bold" : "normal");
      doc.setFontSize(gr * SCHRIFT);
    };
    const kuerzen = (text, max) => {
      if (doc.getTextWidth(text) <= max) return text;
      let t = text;
      while (t.length > 1 && doc.getTextWidth(t + "…") > max) t = t.slice(0, -1);
      return t + "…";
    };

    /* Kopfhöhe: längster Spaltenname passt hinein */
    schrift(fs(7.6), true);
    const laengster = Math.max(...spalten.filter((s) => s.typ === "farbe").map((s) => doc.getTextWidth(s.text)), 60);
    const KOPF = Math.min(laengster + fs(16), 190);
    const GRP = fs(15),
      ZH = fs(32),
      TAG = fs(26),
      SUM = fs(29);

    function blattGrund() {
      farbe(BLATT);
      doc.rect(0, 0, W, H, "F");
    }
    function kopfZeichnen(y) {
      schrift(fs(11.5), true);
      tinte(HELL);
      doc.text(titel, RAND, y + fs(11));
      schrift(fs(7.5), false);
      tinte(GRAU);
      doc.text(zeitraum, RAND, y + fs(21));
      y += fs(32);
      /* Gruppenzeile */
      farbe(ZEILE0);
      doc.rect(RAND, y, tabBreite, GRP, "F");
      schrift(fs(5.8), true);
      tinte(GRAU);
      gruppen.forEach((g) => {
        const x0 = xs[g.von],
          x1 = xs[g.bis] + breiten[g.bis];
        const gross = g.text.toUpperCase();
        const weit = gross.split("").join(" ");
        const t = doc.getTextWidth(weit) <= x1 - x0 - 4 ? weit : gross; // gesperrt nur, wenn Platz ist
        doc.text(kuerzen(t, x1 - x0 - 2), (x0 + x1) / 2, y + GRP * 0.66, { align: "center" });
      });
      y += GRP + fs(4);
      /* Spaltenköpfe */
      spalten.forEach((s, i) => {
        const x = xs[i],
          b = breiten[i];
        if (s.typ === "farbe") {
          const px = x + fs(1.5),
            pb = b - fs(3);
          farbe(mische(s.farbe, ZEILE0, 0.85));
          doc.roundedRect(px, y, pb, KOPF, fs(7), fs(7), "F");
          let gr = fs(7.6);
          schrift(gr, true);
          while (doc.getTextWidth(s.text) > KOPF - fs(10) && gr > fs(5)) schrift((gr -= 0.3), true);
          gr *= SCHRIFT;
          tinte([255, 255, 255]);
          doc.text(s.text, x + b / 2 + gr * 0.35, y + KOPF - fs(6), { angle: 90 });
        } else if (s.typ !== "luecke" && s.text) {
          schrift(fs(7.4), true);
          tinte([201, 214, 228]);
          const rechts = s.typ === "zahl";
          const tx = rechts ? x + b - fs(6) : s.typ === "alt" ? x + b / 2 : x + fs(5);
          doc.text(kuerzen(s.text, b - fs(6)), tx, y + KOPF - fs(6), { align: rechts ? "right" : s.typ === "alt" ? "center" : "left" });
          stift([42, 62, 90]);
          doc.setLineWidth(fs(1));
          doc.line(x, y + KOPF, x + b, y + KOPF);
        }
      });
      return y + KOPF + fs(6);
    }

    function haken(cx, cy, g) {
      doc.setLineWidth(g * 0.16);
      doc.setLineCap("round");
      doc.setLineJoin("round");
      doc.lines(
        [
          [g * 0.28, g * 0.28],
          [g * 0.5, -g * 0.58],
        ],
        cx - g * 0.38,
        cy + g * 0.02,
        [1, 1],
        "S",
      );
    }
    function kreuz(cx, cy, g) {
      doc.setLineWidth(g * 0.14);
      doc.setLineCap("round");
      const r = g * 0.26;
      doc.line(cx - r, cy - r, cx + r, cy + r);
      doc.line(cx - r, cy + r, cx + r, cy - r);
    }

    function zeileZeichnen(z, y, nr) {
      if (z.art === "tag") {
        schrift(fs(7.4), true);
        const tw = doc.getTextWidth(z.text) + fs(16);
        farbe(BLAU);
        doc.roundedRect(RAND, y + fs(5), tw, TAG - fs(7), (TAG - fs(7)) / 2, (TAG - fs(7)) / 2, "F");
        tinte([255, 255, 255]);
        doc.text(z.text, RAND + fs(8), y + fs(5) + (TAG - fs(7)) * 0.66);
        return y + TAG;
      }
      const hoehe = z.art === "summe" ? SUM : ZH;
      const grund = z.art === "summe" ? [11, 23, 38] : nr % 2 ? ZEILE1 : ZEILE0;
      spalten.forEach((s, i) => {
        if (s.typ === "luecke") return;
        farbe(grund);
        doc.rect(xs[i], y, breiten[i], hoehe, "F");
      });
      stift(LINIE);
      doc.setLineWidth(fs(0.6));
      spalten.forEach((s, i) => {
        if (s.typ !== "luecke") doc.line(xs[i], y + hoehe, xs[i] + breiten[i], y + hoehe);
      });
      const mitte = y + hoehe / 2;
      z.zellen.forEach((c, i) => {
        const s = spalten[i];
        if (!s || s.typ === "luecke") return;
        const x = xs[i],
          b = breiten[i];
        if (c.art === "haken" || c.art === "nein" || c.art === "wert") {
          const g = Math.min(b - fs(4), hoehe - fs(7));
          const pb = Math.max(g, c.art === "wert" ? doc.getTextWidth(c.text) + fs(6) : g);
          const anteil = c.art === "nein" ? 0.62 : z.art === "summe" ? 0.6 : 0.75;
          farbe(mische(c.farbe, ZEILE0, anteil));
          doc.roundedRect(x + (b - pb) / 2, mitte - g / 2, pb, g, fs(4.5), fs(4.5), "F");
          stift([255, 255, 255]);
          if (c.art === "haken") haken(x + b / 2, mitte, g);
          else if (c.art === "nein") kreuz(x + b / 2, mitte, g);
          else {
            schrift(fs(8.4), true);
            tinte([255, 255, 255]);
            doc.text(c.text, x + b / 2, mitte + fs(3.8), { align: "center" });
          }
          return;
        }
        if (c.art === "name") {
          schrift(fs(8.4), true);
          tinte(HELL);
          const name = kuerzen(c.text, b - fs(8));
          if (c.zusatz) {
            doc.text(name, x + fs(4), mitte - fs(1.6));
            schrift(fs(6.6), false);
            tinte([180, 195, 212]);
            doc.text(kuerzen(c.zusatz, b - fs(8)), x + fs(4), mitte + fs(9.4));
          } else doc.text(name, x + fs(4), mitte + fs(3.8));
          return;
        }
        if (!c.text) return;
        const zahl = s.typ === "zahl";
        schrift(fs(z.art === "summe" || zahl || s.typ === "zeit" ? 8.4 : 7.6), z.art === "summe" || zahl || s.typ === "zeit");
        tinte(c.text === "–" ? [111, 129, 151] : HELL);
        if (zahl) doc.text(kuerzen(c.text, b - fs(8)), x + b - fs(6), mitte + fs(3.8), { align: "right" });
        else if (s.typ === "zeit" || s.typ === "name") doc.text(kuerzen(c.text, b - fs(8)), x + fs(4), mitte + fs(3.8));
        else doc.text(kuerzen(c.text, b - fs(4)), x + b / 2, mitte + fs(3.8), { align: "center" });
      });
      return y + hoehe;
    }

    blattGrund();
    let y = kopfZeichnen(RAND);
    let nr = 0;
    zeilen.forEach((z) => {
      const h = z.art === "tag" ? TAG + ZH : z.art === "summe" ? SUM : ZH; // Tageszeile nie allein unten
      if (y + h > H - RAND) {
        doc.addPage("a4", "landscape");
        blattGrund();
        y = kopfZeichnen(RAND);
      }
      if (z.art === "eintrag") nr++;
      y = zeileZeichnen(z, y, nr);
    });
    return doc;
  }

  /* ---------- Bauen, dann teilen ---------- */
  async function pdfBauen(mo) {
    const JsPDF = await jspdfLaden();
    const start = mondayOf(new Date(mo));
    const ende = new Date(start);
    ende.setDate(ende.getDate() + 6);
    const kw = isoWeek(start);
    const name = me ? `${me.vorname || ""} ${me.nachname || ""}`.trim() : "";
    const daten = lesen(druckTabelleAufbereiten(statTabelleFuer(start)));
    const doc = zeichnen(JsPDF, daten, sauber(name || "Statistik"), `KW ${kw.week} · ${fmt(start)} – ${fmt(ende)}`);
    const dateiname = `Statistik KW${String(kw.week).padStart(2, "0")} ${kw.year || start.getFullYear()}${name ? " " + name : ""}.pdf`.replace(/[\\/:*?"<>|]/g, "");
    return new File([doc.output("blob")], dateiname, { type: "application/pdf" });
  }
  window.statistikPdfBauen = pdfBauen;

  async function teilen(datei) {
    try {
      if (navigator.canShare && navigator.canShare({ files: [datei] })) {
        await navigator.share({ files: [datei], title: datei.name });
        return true;
      }
    } catch (e) {
      if (e && e.name === "AbortError") return true; // im Teilen-Menü abgebrochen
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(datei);
    a.download = datei.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    return true;
  }

  statPdf = function () {
    kwDialog("Statistik als PDF", monday, async (mo) => {
      simpleDialog("PDF wird erstellt …", "", `<div class="pdflaedt"><span></span></div>`, () => closeModal(), "Abbrechen");
      let datei;
      try {
        datei = await pdfBauen(mo);
      } catch (e) {
        console.error(e);
        simpleDialog("PDF nicht erstellt", "", `<p class="err">${entschaerfeText(e.message || String(e))}</p>`, () => closeModal(), "OK");
        return;
      }
      /* Teilen braucht einen frischen Fingertipp – darum ein eigener Knopf */
      simpleDialog(
        "PDF ist fertig",
        entschaerfeText(datei.name),
        `<p class="hinweis">Tippe auf „Teilen / Sichern“: Dort kannst du das PDF in „Dateien“ sichern, per Mail oder AirDrop verschicken oder drucken.</p>`,
        async () => {
          await teilen(datei);
          closeModal();
        },
        "Teilen / Sichern",
      );
    });
  };
})();
