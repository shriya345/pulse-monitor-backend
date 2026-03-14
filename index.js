require("dotenv").config();
const express = require("express");
const cors = require("cors");
const cron = require("node-cron");
const axios = require("axios");
const { Pool } = require("pg");

const app = express();
app.use(cors());
app.use(express.json());

// Connect to database
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// ── Health check a single monitor ──────────────────────────────
async function checkMonitor(monitor) {
  const start = Date.now();
  let isUp = false;
  let statusCode = 0;
  let latency = 0;

  try {
    const response = await axios.get(monitor.url, { timeout: 10000 });
    isUp = response.status < 400;
    statusCode = response.status;
    latency = Date.now() - start;
  } catch (err) {
    isUp = false;
    statusCode = err.response?.status || 0;
    latency = 0;
  }

  // Save result to database
  await pool.query(
    "INSERT INTO logs (monitor_id, is_up, latency_ms, status_code) VALUES ($1, $2, $3, $4)",
    [monitor.id, isUp, latency, statusCode]
  );

  console.log(`[${new Date().toLocaleTimeString()}] ${monitor.name} — ${isUp ? "UP" : "DOWN"} ${latency}ms`);
}

// ── Run all monitors every 30 seconds ──────────────────────────
cron.schedule("*/30 * * * * *", async () => {
  const { rows } = await pool.query("SELECT * FROM monitors WHERE enabled = true");
  for (const monitor of rows) {
    await checkMonitor(monitor);
  }
});

// ── API Routes ──────────────────────────────────────────────────
app.get("/monitors", async (req, res) => {
  const { rows } = await pool.query("SELECT * FROM monitors ORDER BY id");
  res.json(rows);
});

app.post("/monitors", async (req, res) => {
  const { name, url, interval_seconds, threshold } = req.body;
  const { rows } = await pool.query(
    "INSERT INTO monitors (name, url, interval_seconds, threshold) VALUES ($1, $2, $3, $4) RETURNING *",
    [name, url, interval_seconds || 30, threshold || 3]
  );
  res.json(rows[0]);
});

app.get("/logs/:id", async (req, res) => {
  const { rows } = await pool.query(
    "SELECT * FROM logs WHERE monitor_id = $1 ORDER BY checked_at DESC LIMIT 100",
    [req.params.id]
  );
  res.json(rows);
});

app.get("/status", async (req, res) => {
  const { rows: monitors } = await pool.query("SELECT * FROM monitors WHERE enabled = true");
  const results = [];
  for (const m of monitors) {
    const { rows: logs } = await pool.query(
      "SELECT * FROM logs WHERE monitor_id = $1 ORDER BY checked_at DESC LIMIT 20",
      [m.id]
    );
    const uptime = logs.length ? Math.round(logs.filter(l => l.is_up).length / logs.length * 100) : 100;
    const lastLog = logs[0];
    results.push({ ...m, uptime, lastStatus: lastLog?.is_up, lastLatency: lastLog?.latency_ms });
  }
  res.json(results);
});

// ── Start server ────────────────────────────────────────────────
const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`✅ Pulse Monitor backend running on port ${PORT}`));
