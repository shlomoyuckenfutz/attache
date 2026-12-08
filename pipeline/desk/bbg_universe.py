"""Symbol catalog for Bloomberg By Attaché (free delayed quotes only; no vendor names in output).

Each row: key, feed symbol, display name, monitor group, kind (px|yld), decimals, clock (rth|24h|daily|fx|world),
views it belongs to (set of tags).
"""

# fmt: off
CATALOG = [
    # ---- U.S. indexes (cash) ----
    ("SPX", "^GSPC", "S&P 500", "U.S. indexes", "px", 2, "rth"),
    ("NDX", "^NDX", "Nasdaq-100", "U.S. indexes", "px", 2, "rth"),
    ("COMP", "^IXIC", "Nasdaq Composite", "U.S. indexes", "px", 2, "rth"),
    ("DJI", "^DJI", "Dow Jones", "U.S. indexes", "px", 2, "rth"),
    ("RUT", "^RUT", "Russell 2000", "U.S. indexes", "px", 2, "rth"),
    ("RSP", "RSP", "S&P 500 equal weight", "U.S. indexes", "px", 2, "rth"),
    # ---- index futures ----
    ("ES", "ES=F", "S&P 500 E-mini", "Index futures", "px", 2, "24h"),
    ("NQ", "NQ=F", "Nasdaq-100 E-mini", "Index futures", "px", 2, "24h"),
    ("YM", "YM=F", "Dow E-mini", "Index futures", "px", 0, "24h"),
    ("RTY", "RTY=F", "Russell 2000 E-mini", "Index futures", "px", 1, "24h"),
    ("NKD", "NIY=F", "Nikkei 225 (USD)", "Index futures", "px", 0, "24h"),
    # ---- volatility ----
    ("VIX", "^VIX", "VIX (30-day)", "Volatility", "px", 2, "rth"),
    ("VIX9D", "^VIX9D", "VIX 9-day", "Volatility", "px", 2, "rth"),
    ("VIX3M", "^VIX3M", "VIX 3-month", "Volatility", "px", 2, "rth"),
    ("VIX6M", "^VIX6M", "VIX 6-month", "Volatility", "px", 2, "rth"),
    ("VVIX", "^VVIX", "VVIX (vol of VIX)", "Volatility", "px", 2, "rth"),
    ("VXN", "^VXN", "VXN (Nasdaq-100)", "Volatility", "px", 2, "rth"),
    ("MOVE", "^MOVE", "MOVE (bond volatility)", "Volatility", "px", 2, "rth"),
    # ---- U.S. rates (yields) ----
    ("US3M", "^IRX", "3-month bill", "U.S. rates", "yld", 3, "rth"),
    ("US2Y", None, "2-year yield", "U.S. rates", "yld", 3, "daily"),
    ("US5Y", "^FVX", "5-year yield", "U.S. rates", "yld", 3, "rth"),
    ("US10Y", "^TNX", "10-year yield", "U.S. rates", "yld", 3, "rth"),
    ("US30Y", "^TYX", "30-year yield", "U.S. rates", "yld", 3, "rth"),
    # ---- rates & bond futures ----
    ("ZT", "ZT=F", "2-Year T-Note", "Rates & bond futures", "px", 3, "24h"),
    ("ZF", "ZF=F", "5-Year T-Note", "Rates & bond futures", "px", 3, "24h"),
    ("ZN", "ZN=F", "10-Year T-Note", "Rates & bond futures", "px", 3, "24h"),
    ("TN", "TN=F", "Ultra 10-Year T-Note", "Rates & bond futures", "px", 3, "24h"),
    ("ZB", "ZB=F", "30-Year T-Bond", "Rates & bond futures", "px", 3, "24h"),
    ("UB", "UB=F", "Ultra T-Bond", "Rates & bond futures", "px", 3, "24h"),
    ("ZQ", "ZQ=F", "30-Day Fed Funds", "Rates & bond futures", "px", 3, "24h"),
    # ---- dollar & currencies ----
    ("DXY", "DX-Y.NYB", "Dollar index", "Dollar & currencies", "px", 3, "24h"),
    ("EURUSD", "EURUSD=X", "EUR/USD", "Dollar & currencies", "px", 4, "fx"),
    ("GBPUSD", "GBPUSD=X", "GBP/USD", "Dollar & currencies", "px", 4, "fx"),
    ("USDJPY", "JPY=X", "USD/JPY", "Dollar & currencies", "px", 3, "fx"),
    ("USDMXN", "MXN=X", "USD/MXN", "Dollar & currencies", "px", 4, "fx"),
    ("USDBRL", "BRL=X", "USD/BRL", "Dollar & currencies", "px", 4, "fx"),
    ("USDARS", "ARS=X", "USD/ARS", "Dollar & currencies", "px", 2, "fx"),
    # ---- currency futures ----
    ("6E", "6E=F", "Euro FX", "Currency futures", "px", 4, "24h"),
    ("6J", "6J=F", "Japanese Yen", "Currency futures", "px", 6, "24h"),
    ("6B", "6B=F", "British Pound", "Currency futures", "px", 4, "24h"),
    ("6A", "6A=F", "Australian Dollar", "Currency futures", "px", 4, "24h"),
    ("6C", "6C=F", "Canadian Dollar", "Currency futures", "px", 4, "24h"),
    # ---- metals ----
    ("GOLD", "GC=F", "Gold", "Metals", "px", 1, "24h"),
    ("SILVER", "SI=F", "Silver", "Metals", "px", 3, "24h"),
    ("COPPER", "HG=F", "Copper", "Metals", "px", 3, "24h"),
    ("PLAT", "PL=F", "Platinum", "Metals", "px", 1, "24h"),
    ("PALL", "PA=F", "Palladium", "Metals", "px", 1, "24h"),
    # ---- energy ----
    ("WTI", "CL=F", "WTI crude", "Energy", "px", 2, "24h"),
    ("BRENT", "BZ=F", "Brent crude", "Energy", "px", 2, "24h"),
    ("NG", "NG=F", "Natural Gas", "Energy", "px", 3, "24h"),
    ("RBOB", "RB=F", "Gasoline RBOB", "Energy", "px", 4, "24h"),
    ("HO", "HO=F", "Heating Oil", "Energy", "px", 4, "24h"),
    # ---- agriculture & livestock ----
    ("CORN", "ZC=F", "Corn", "Agriculture", "px", 2, "24h"),
    ("WHEAT", "ZW=F", "Wheat (SRW)", "Agriculture", "px", 2, "24h"),
    ("KWHEAT", "KE=F", "KC HRW Wheat", "Agriculture", "px", 2, "24h"),
    ("SOY", "ZS=F", "Soybeans", "Agriculture", "px", 2, "24h"),
    ("SMEAL", "ZM=F", "Soybean Meal", "Agriculture", "px", 1, "24h"),
    ("SOIL", "ZL=F", "Soybean Oil", "Agriculture", "px", 2, "24h"),
    ("OATS", "ZO=F", "Oats", "Agriculture", "px", 2, "24h"),
    ("RICE", "ZR=F", "Rough Rice", "Agriculture", "px", 3, "24h"),
    ("COFFEE", "KC=F", "Coffee", "Agriculture", "px", 2, "24h"),
    ("COCOA", "CC=F", "Cocoa", "Agriculture", "px", 0, "24h"),
    ("SUGAR", "SB=F", "Sugar", "Agriculture", "px", 2, "24h"),
    ("COTTON", "CT=F", "Cotton", "Agriculture", "px", 2, "24h"),
    ("OJ", "OJ=F", "Orange Juice", "Agriculture", "px", 2, "24h"),
    ("CATTLE", "LE=F", "Live Cattle", "Agriculture", "px", 3, "24h"),
    ("FEEDER", "GF=F", "Feeder Cattle", "Agriculture", "px", 3, "24h"),
    ("HOGS", "HE=F", "Lean Hogs", "Agriculture", "px", 3, "24h"),
    # ---- crypto ----
    ("BTC", "BTC-USD", "Bitcoin", "Crypto", "px", 0, "24h"),
    ("ETH", "ETH-USD", "Ether", "Crypto", "px", 0, "24h"),
    # ---- credit & bond ETFs ----
    ("HYG", "HYG", "High-yield bonds", "Credit & bonds", "px", 2, "rth"),
    ("JNK", "JNK", "High-yield bonds (JNK)", "Credit & bonds", "px", 2, "rth"),
    ("LQD", "LQD", "Investment-grade bonds", "Credit & bonds", "px", 2, "rth"),
    ("IEF", "IEF", "7-10Y Treasuries", "Credit & bonds", "px", 2, "rth"),
    ("TLT", "TLT", "20Y+ Treasuries", "Credit & bonds", "px", 2, "rth"),
    ("SHY", "SHY", "1-3Y Treasuries", "Credit & bonds", "px", 2, "rth"),
    ("BKLN", "BKLN", "Senior loans", "Credit & bonds", "px", 2, "rth"),
    ("EMB", "EMB", "EM dollar bonds", "Credit & bonds", "px", 2, "rth"),
]
SECTORS = [("XLK", "Technology"), ("XLC", "Comm. services"), ("XLY", "Discretionary"), ("XLF", "Financials"),
           ("XLV", "Health care"), ("XLI", "Industrials"), ("XLP", "Staples"), ("XLE", "Energy"),
           ("XLB", "Materials"), ("XLU", "Utilities"), ("XLRE", "Real estate")]
INDUSTRY = [("SMH", "Semiconductors"), ("SOXX", "Semiconductors (SOXX)"), ("IGV", "Software"), ("XBI", "Biotech"),
            ("KRE", "Regional banks"), ("XHB", "Homebuilders"), ("ITB", "Home construction"), ("XRT", "Retail"),
            ("GDX", "Gold miners"), ("XME", "Metals & mining"), ("COPX", "Copper miners"), ("URA", "Uranium"),
            ("TAN", "Solar"), ("PBW", "Clean energy"), ("JETS", "Airlines"), ("ITA", "Aerospace & defense"),
            ("ARKK", "Innovation")]
for k, n in SECTORS:
    CATALOG.append((k, k, n, "Sectors", "px", 2, "rth"))
for k, n in INDUSTRY:
    CATALOG.append((k, k, n, "Industry groups", "px", 2, "rth"))

# world indexes by region; session hours are local exchange hours (open, close) with the exchange time zone
WORLD = [
    # key, feed, name, region, tz, open, close
    ("SPX", "^GSPC", "S&P 500", "Americas", "America/New_York", "09:30", "16:00"),
    ("COMP", "^IXIC", "Nasdaq Composite", "Americas", "America/New_York", "09:30", "16:00"),
    ("DJI", "^DJI", "Dow Jones", "Americas", "America/New_York", "09:30", "16:00"),
    ("RUT", "^RUT", "Russell 2000", "Americas", "America/New_York", "09:30", "16:00"),
    ("TSX", "^GSPTSE", "Canada S&P/TSX", "Americas", "America/Toronto", "09:30", "16:00"),
    ("MXX", "^MXX", "Mexico IPC", "Americas", "America/Mexico_City", "08:30", "15:00"),
    ("BVSP", "^BVSP", "Brazil Bovespa", "Americas", "America/Sao_Paulo", "10:00", "17:00"),
    ("MERV", "MERV.BA", "Argentina Merval", "Americas", "America/Argentina/Buenos_Aires", "11:00", "17:00"),
    ("SX5E", "^STOXX50E", "Euro Stoxx 50", "Europe", "Europe/Berlin", "09:00", "17:30"),
    ("DAX", "^GDAXI", "Germany DAX", "Europe", "Europe/Berlin", "09:00", "17:30"),
    ("FTSE", "^FTSE", "UK FTSE 100", "Europe", "Europe/London", "08:00", "16:30"),
    ("CAC", "^FCHI", "France CAC 40", "Europe", "Europe/Paris", "09:00", "17:30"),
    ("IBEX", "^IBEX", "Spain IBEX 35", "Europe", "Europe/Madrid", "09:00", "17:30"),
    ("FTMIB", "FTSEMIB.MI", "Italy FTSE MIB", "Europe", "Europe/Rome", "09:00", "17:30"),
    ("SMI", "^SSMI", "Swiss SMI", "Europe", "Europe/Zurich", "09:00", "17:30"),
    ("N225", "^N225", "Japan Nikkei 225", "Asia-Pacific", "Asia/Tokyo", "09:00", "15:30"),
    ("HSI", "^HSI", "Hong Kong Hang Seng", "Asia-Pacific", "Asia/Hong_Kong", "09:30", "16:00"),
    ("SSEC", "000001.SS", "China Shanghai Comp.", "Asia-Pacific", "Asia/Shanghai", "09:30", "15:00"),
    ("KOSPI", "^KS11", "Korea KOSPI", "Asia-Pacific", "Asia/Seoul", "09:00", "15:30"),
    ("AXJO", "^AXJO", "Australia ASX 200", "Asia-Pacific", "Australia/Sydney", "10:00", "16:00"),
    ("NIFTY", "^NSEI", "India Nifty 50", "Asia-Pacific", "Asia/Kolkata", "09:15", "15:30"),
    ("TWII", "^TWII", "Taiwan TAIEX", "Asia-Pacific", "Asia/Taipei", "09:00", "13:30"),
    ("JKSE", "^JKSE", "Indonesia Jakarta", "Asia-Pacific", "Asia/Jakarta", "09:00", "16:00"),
]
_have = {c[0] for c in CATALOG}
for k, s, n, reg, tz, o, c in WORLD:
    if k not in _have:
        CATALOG.append((k, s, n, "World indexes", "px", 2, "world"))
COUNTRY_ETF = [("ECH", "Chile"), ("EPU", "Peru"), ("COLO", "Colombia"), ("EPOL", "Poland"), ("KSA", "Saudi Arabia"),
               ("THD", "Thailand"), ("EPHE", "Philippines"), ("VNM", "Vietnam"), ("TUR", "Turkey"), ("EFA", "Developed ex-US"),
               ("EEM", "Emerging markets")]
for k, n in COUNTRY_ETF:
    CATALOG.append((k, k, n, "Country ETFs", "px", 2, "rth"))

# megacaps: breadth / sentiment constituent set (not shown as monitor rows)
MEGA = ["AAPL", "MSFT", "NVDA", "AVGO", "AMD", "MU", "AMZN", "TSLA", "HD", "MCD", "NKE", "SBUX", "JPM", "V", "MA", "BAC",
        "GS", "WFC", "LLY", "UNH", "JNJ", "MRK", "ABBV", "PFE", "GOOGL", "META", "NFLX", "DIS", "CMCSA", "GE", "CAT",
        "RTX", "HON", "UPS", "PG", "KO", "PEP", "COST", "WMT", "XOM", "CVX", "LIN", "NEE", "PLD", "AMT", "CRM", "ORCL",
        "ADBE", "CSCO", "INTC", "QCOM", "TXN", "IBM", "T", "VZ", "PM", "MDT", "TMO", "ABT", "LOW", "TGT", "DE", "BA"]
# fmt: on

INTRADAY = {"ES", "NQ", "RTY", "YM", "SPX", "SPY", "QQQ", "IWM", "VIX", "VIX9D", "VVIX", "US10Y", "US30Y",
            "DXY", "USDJPY", "WTI", "GOLD", "SILVER", "BTC"}
# keep SPY/QQQ/IWM in the catalog under a group
for k, n in (("SPY", "S&P 500 ETF"), ("QQQ", "Nasdaq-100 ETF"), ("IWM", "Russell 2000 ETF")):
    if k not in {c[0] for c in CATALOG}:
        CATALOG.insert(6, (k, k, n, "U.S. indexes", "px", 2, "rth"))

GROUP_ORDER = ["U.S. indexes", "Index futures", "Volatility", "U.S. rates", "Rates & bond futures", "Dollar & currencies",
               "Currency futures", "Metals", "Energy", "Agriculture", "Crypto", "Credit & bonds", "World indexes",
               "Country ETFs", "Sectors", "Industry groups"]
