"""Positioning board: one test group per shipped item (1-8). Values must match the dated input; gaps say 'awaiting update'."""
import json, re, tempfile, unittest, copy
from datetime import datetime, timezone, timedelta
from pathlib import Path
import gamma_board as G
from tests import test_public_names as N

ROOT = Path(__file__).resolve().parents[3]
BOARD = ROOT / "pipeline/inputs/positioning/board.json"
RAW = json.loads(BOARD.read_text())
D = G.validate(copy.deepcopy(RAW))
PLAN = json.loads((ROOT / "pipeline/inputs/plan.json").read_text())
SPYW = G.spy_week_levels(ROOT / "pipeline/inputs/plans")
PAGE = G.map_page(D, PLAN, SPYW, "test")
DAILY, WEEKLY = G.daily_section(D), G.weekly_section(D)
CMD = G.command_payload(D)
ALL = PAGE + DAILY + WEEKLY + json.dumps(CMD, ensure_ascii=False)
NEXT_DAY_BANDS = ["7287.32", "7402.14"]  # leftover Tuesday bands stay off the board


class I1_GammaLevels(unittest.TestCase):
    def test_values_and_regimes_per_expiry_board(self):
        L = D["levels"]
        self.assertEqual((L["SPX"]["2026-12-07"]["flip"], L["SPX"]["2026-12-07"]["magnet"], L["SPX"]["2026-12-07"]["regime"]), (7387.21, 7300.0, "NEG"))
        self.assertEqual(L["SPY"]["2026-12-18"]["regime"], "NEG")
        self.assertEqual(L["SPX"]["2026-12-07"]["net_gex"], "−$985.5M")
        self.assertEqual((L["NDX"]["2026-12-07"]["flip"], L["NDX"]["2026-12-07"]["magnet"], L["NDX"]["2026-12-07"]["regime"]), (27082.87, 27000.0, "NEG"))
        self.assertEqual(L["NDX"]["2026-12-07"]["net_gex"], "−$45.0M")

    def test_tables_cover_every_ticker_and_expiry(self):
        for s in ("SPX", "SPY", "QQQ", "NDX"):
            for ex in ("12/7", "12/18"):
                self.assertRegex(WEEKLY, rf"<td>{s}</td><td>{ex}</td>")
        for s in ("SPX", "SPY", "QQQ", "NDX"):
            self.assertRegex(DAILY, rf"<td>{s}</td><td>12/7</td>")
        self.assertIn("Fri 12/4 close", DAILY); self.assertIn("FRI 12/4 CLOSE", WEEKLY); self.assertIn("Fri 12/4 close", CMD["gamma"]["h"])

    def test_bad_input_is_dropped_not_rendered(self):
        r = copy.deepcopy(RAW); r["levels"]["SPX"]["2026-12-07"] = {"flip": "x", "magnet": float("nan")}
        d = G.validate(r); self.assertIsNone(d["levels"]["SPX"]["2026-12-07"])
        self.assertEqual(G.validate({"asof": "bad"}), {})
        self.assertIn("awaiting update", G.daily_section({}))


class I2_EsNqConversion(unittest.TestCase):
    def test_es_is_spx_plus_plan_basis(self):
        self.assertEqual(D["es_basis"], 5.93)
        self.assertIn("<td>7305.93</td>", DAILY)  # SPX 12/7 magnet 7300 + 5.93
        es = [r for r in CMD["tiles"] if r["h"].startswith("ES")][0]
        self.assertIn("magnet 7305.93", es["rows"][0][1])  # 12/7 7300 + 5.93

    def test_nq_uses_sourced_basis_and_no_equity_es(self):
        self.assertEqual(D["nq_basis"], 29.11)
        self.assertIn("NQ", DAILY)
        self.assertNotIn("no sourced NQ–NDX basis", DAILY)
        self.assertIn("<td>27029.11</td>", DAILY)  # NDX 12/7 magnet 27000 + 29.11
        self.assertIn("<td>27111.98</td>", DAILY)  # NDX 12/7 flip 27082.87 + 29.11
        self.assertNotIn("69.49", ALL)


class I3_WeeklyExpectedMove(unittest.TestCase):
    def test_weekly_rows_shown_next_day_bands_not(self):
        line = G.em_line(D)
        self.assertTrue(line.startswith("Weekly expected move to Fri 12/11 (Fri 12/4 close)"))
        for s in ("SPX 7139.95–7454.19", "SPY 712.36–743.80", "QQQ 632.36–676.46"):
            self.assertIn(s, line)
        self.assertNotIn("NDX 25770.64–27682.14", line)
        for v in NEXT_DAY_BANDS:
            self.assertNotIn(v, ALL)
        self.assertEqual(list(CMD["im_extra"]["rows"][1]), ["SPY", "712.36–743.80 (±2.16%)"])


class I4_Calendar(unittest.TestCase):
    def test_holiday_week_pt_times(self):
        pt = timezone(timedelta(hours=-8))
        rows = G.calendar_rows(D)
        self.assertFalse(any(r["day"] in ("Thu 12/3", "Fri 12/4") for r in rows))  # past days drop off the countdown
        self.assertTrue(any(r["day"] == "Mon 12/7" and "consumer credit" in r["name"].lower() and r["pt"] == "12:00 PM PT" for r in rows))
        e = [r for r in rows if r["day"] == "Wed 12/9" and "FOMC decision" in r["name"]][0]; self.assertEqual(e["pt"], "11:00 AM PT")
        g = [r for r in rows if r["day"] == "Thu 12/10" and "CPI" in r["name"]][0]; self.assertEqual(g["pt"], "5:30 AM PT")
        t = datetime.fromisoformat(g["utc"].replace("Z", "+00:00")).astimezone(pt)
        self.assertEqual((t.hour, t.minute), (5, 30))


class I5_Flow(unittest.TestCase):
    def test_flow_figures(self):
        f = [r for r in CMD["tiles"] if r["h"] == "FLOW"][0]
        self.assertEqual(f["v"], "−$983.9M (SPY) bearish"); self.assertEqual(f["d"], "Fri 12/4 close")  # flow carries its own session date
        self.assertIn(["put/call", "1.77"], f["rows"])
        self.assertIn("QQQ", f["note"])


class I6_Seasonality(unittest.TestCase):
    def test_spx_qqq_week_and_month(self):
        s = [r for r in CMD["tiles"] if r["h"] == "SEASONALITY"][0]
        keys = [k for k, _ in s["rows"]]
        self.assertEqual(keys, ["SPY week", "SPX week", "QQQ week", "SPY Dec", "SPX Dec", "QQQ Dec"])  # month label follows the data
        self.assertIn("median +1.62%", s["rows"][3][1]); self.assertIn("median +1.40%", s["rows"][4][1]); self.assertIn("median +0.87%", s["rows"][5][1]); self.assertIn("not a forecast", s["note"])
        self.assertIn("Week 50", s["rows"][0][1]); self.assertIn("Week 50", WEEKLY)


class I7_GammaMap(unittest.TestCase):
    def test_every_ticker_section_and_confluence(self):
        for s in ("es", "spx", "spy", "qqq", "ndx", "nq"):
            self.assertIn(f'id="m-{s}"', PAGE)
        self.assertGreaterEqual(PAGE.count("CONFLUENCE</i>"), 3)
        # SPY 740: Thursday and week call walls stack
        self.assertRegex(PAGE, r">730 <i>CONFLUENCE</i>")
        self.assertIn("SPX close + basis", PAGE)

    def test_no_empty_cells_and_status_for_gaps(self):
        for td in re.findall(r"<td[^>]*>(.*?)</td>", PAGE, re.S):
            self.assertTrue(re.sub("<[^>]+>", "", td).strip(), "empty cell")
        self.assertIn("awaiting update", PAGE)  # put walls not on the board stay awaiting
        self.assertNotRegex(PAGE.lower(), r"\berror\b")

    def test_linked_from_nav(self):
        import ui_shell
        self.assertIn('href="../gammamap/"', ui_shell.bar("daily", "../"))
        self.assertIn("class=on>GAMMA MAP", ui_shell.bar("gammamap", "../"))
        self.assertIn('href="../live-trades/"', ui_shell.bar("daily", "../"))
        self.assertIn("class=on>LIVE TRADES", ui_shell.bar("livetrades", "../"))
        self.assertNotIn("project-b", ui_shell.bar("daily", "../"))
        self.assertNotIn("PROJ B", ui_shell.bar("command", "../"))


class I8_HeaderStamp(unittest.TestCase):
    def test_stamp_set_and_stable_until_content_changes(self):
        src = (ROOT / "pipeline/desk/tests/fixtures/command_legacy.html").read_text()  # patch_command targets the legacy layout
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "c.html"; p.write_text(src)
            G.patch_command(p, D); g1 = self._gl(p)
            self.assertRegex(g1["updated_pt"], r"^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) [A-Z][a-z]{2} \d{1,2}, 20\d\d \d{1,2}:\d\d [AP]M PT$")
            t = p.read_text(); m = re.search(r'(<script id="glance-data" type="application/json">)(.*?)(</script>)', t, re.S)
            g = json.loads(m.group(2)); g["updated_pt"] = "SENTINEL"
            p.write_text(t[:m.start(2)] + json.dumps(g, ensure_ascii=False) + t[m.end(2):])
            G.patch_command(p, D); self.assertEqual(self._gl(p)["updated_pt"], "SENTINEL")  # unchanged content keeps stamp
            p.write_text(p.read_text().replace('id="brief"', 'id="brief" '))
            G.patch_command(p, D); self.assertNotEqual(self._gl(p)["updated_pt"], "SENTINEL")
        self.assertIn("$('#ts').textContent=(window.GL&&GL.updated_pt)||D.updated;", src)

    @staticmethod
    def _gl(p):
        return json.loads(re.search(r'<script id="glance-data" type="application/json">(.*?)</script>', p.read_text(), re.S).group(1))


class NoSourceNames(unittest.TestCase):
    def test_outputs_have_no_names_or_jargon(self):
        rx = N.strict_rx()
        self.assertIsNone(rx.search(ALL))
        self.assertTrue(rx.search("Volt 7550") and rx.search("Surge 7570"))  # the scan itself bites


if __name__ == "__main__":
    unittest.main()
