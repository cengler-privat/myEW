//+------------------------------------------------------------------+
//|                                            EWFiboPilotSync.mq5   |
//|                        EW & Fibo Pilot – MT5 Read-Only Sync EA   |
//|  Sendet offene Positionen & Pending Orders per HTTPS WebRequest  |
//|  an deinen privaten Cloudflare Worker (kein Trading, Read-Only). |
//+------------------------------------------------------------------+
#property copyright "EW & Fibo Pilot"
#property version   "1.00"
#property description "Read-Only Sync für offene MT5-Positionen & Pending Orders (kein Trading)."

input string InpWorkerUrl      = "https://silber-ew-fibo-pilot.cf-5a7.workers.dev/mt-state";
input string InpAppToken       = "";       // Dein X-App-Token aus den PWA-Einstellungen
input int    InpPingSec        = 30;       // On-Demand-Check Intervall in Sek. (schont Wine-UI)
input int    InpIdleSyncSec    = 3600;     // Ruhe-Sync ohne App-Anfrage (Standard: 1x pro Stunde)
input bool   InpIncludeAccount = true;     // Balance/Equity/PnL mitsenden (ohne Kontonummer)
input int    InpTimeoutMs      = 8000;     // WebRequest Timeout in ms

string   g_lastPayload   = "";
datetime g_lastSentAt    = 0;
datetime g_lastTimerTick = 0;
bool     g_tradeDirty    = false;

string GetPingUrl()
{
   string u = InpWorkerUrl;
   StringReplace(u, "/mt-state", "/mt-ping");
   return u;
}

bool CheckRefreshRequested()
{
   if(StringLen(InpAppToken) == 0) return false;
   uchar emptyData[];
   uchar resultData[];
   string resultHeaders;
   string headers = "X-App-Token: " + InpAppToken + "\r\n";
   int code = WebRequest("GET", GetPingUrl(), headers, 4000, emptyData, resultData, resultHeaders);
   if(code < 200 || code >= 300) return false;
   string body = CharArrayToString(resultData, 0, WHOLE_ARRAY, CP_UTF8);
   return (StringFind(body, "\"refreshNeeded\":true") >= 0);
}

//+------------------------------------------------------------------+
//| JSON-String sicher escapen                                       |
//+------------------------------------------------------------------+
string JsonEscape(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\t", " ");
   return s;
}

//+------------------------------------------------------------------+
//| Pending-Order-Typ als Text                                       |
//+------------------------------------------------------------------+
string OrderTypeToStr(long t)
{
   switch((ENUM_ORDER_TYPE)t)
   {
      case ORDER_TYPE_BUY_LIMIT:       return "BUY_LIMIT";
      case ORDER_TYPE_SELL_LIMIT:      return "SELL_LIMIT";
      case ORDER_TYPE_BUY_STOP:        return "BUY_STOP";
      case ORDER_TYPE_SELL_STOP:       return "SELL_STOP";
      case ORDER_TYPE_BUY_STOP_LIMIT:  return "BUY_STOP_LIMIT";
      case ORDER_TYPE_SELL_STOP_LIMIT: return "SELL_STOP_LIMIT";
      default:                         return "ORDER";
   }
}

//+------------------------------------------------------------------+
//| JSON-Payload aus aktuellen MT5-Positionen & Orders bauen         |
//+------------------------------------------------------------------+
string BuildPayloadJson()
{
   string json = "{";

   // Optionaler Account-Block (ohne Login/Kontonummer/Name)
   if(InpIncludeAccount)
   {
      string curr   = JsonEscape(AccountInfoString(ACCOUNT_CURRENCY));
      double bal    = AccountInfoDouble(ACCOUNT_BALANCE);
      double eq     = AccountInfoDouble(ACCOUNT_EQUITY);
      double prof   = AccountInfoDouble(ACCOUNT_PROFIT);
      double fmarg  = AccountInfoDouble(ACCOUNT_MARGIN_FREE);
      double mlevel = AccountInfoDouble(ACCOUNT_MARGIN_LEVEL);

      json += "\"account\":{"
           +  "\"currency\":\"" + curr + "\","
           +  "\"balance\":" + DoubleToString(bal, 2) + ","
           +  "\"equity\":" + DoubleToString(eq, 2) + ","
           +  "\"profit\":" + DoubleToString(prof, 2) + ","
           +  "\"freeMargin\":" + DoubleToString(fmarg, 2) + ","
           +  "\"marginLevel\":" + DoubleToString(mlevel, 1)
           +  "},";
   }

   // Offene Positionen
   json += "\"positions\":[";
   int posTotal = PositionsTotal();
   int posWritten = 0;
   for(int i = 0; i < posTotal; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0 || !PositionSelectByTicket(ticket))
         continue;

      string sym    = PositionGetString(POSITION_SYMBOL);
      int    digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      if(digits <= 0 || digits > 8) digits = 5;

      long   ptype  = PositionGetInteger(POSITION_TYPE);
      string tstr   = (ptype == POSITION_TYPE_SELL) ? "SELL" : "BUY";
      double vol    = PositionGetDouble(POSITION_VOLUME);
      double openP  = PositionGetDouble(POSITION_PRICE_OPEN);
      double curP   = PositionGetDouble(POSITION_PRICE_CURRENT);
      double sl     = PositionGetDouble(POSITION_SL);
      double tp     = PositionGetDouble(POSITION_TP);
      double profit = PositionGetDouble(POSITION_PROFIT);
      double swap   = PositionGetDouble(POSITION_SWAP);
      string otime  = TimeToString((datetime)PositionGetInteger(POSITION_TIME), TIME_DATE | TIME_SECONDS);
      string comm   = JsonEscape(PositionGetString(POSITION_COMMENT));

      if(posWritten > 0) json += ",";
      json += "{"
           +  "\"ticket\":\"" + IntegerToString((long)ticket) + "\","
           +  "\"rawSymbol\":\"" + JsonEscape(sym) + "\","
           +  "\"type\":\"" + tstr + "\","
           +  "\"volume\":" + DoubleToString(vol, 2) + ","
           +  "\"openPrice\":" + DoubleToString(openP, digits) + ","
           +  "\"currentPrice\":" + DoubleToString(curP, digits) + ","
           +  "\"sl\":" + DoubleToString(sl, digits) + ","
           +  "\"tp\":" + DoubleToString(tp, digits) + ","
           +  "\"profit\":" + DoubleToString(profit, 2) + ","
           +  "\"swap\":" + DoubleToString(swap, 2) + ","
           +  "\"openTime\":\"" + otime + "\","
           +  "\"comment\":\"" + comm + "\""
           +  "}";
      posWritten++;
   }
   json += "],";

   // Pending Orders
   json += "\"orders\":[";
   int ordTotal = OrdersTotal();
   int ordWritten = 0;
   for(int i = 0; i < ordTotal; i++)
   {
      ulong ticket = OrderGetTicket(i);
      if(ticket == 0 || !OrderSelect(ticket))
         continue;

      string sym    = OrderGetString(ORDER_SYMBOL);
      int    digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      if(digits <= 0 || digits > 8) digits = 5;

      string tstr   = OrderTypeToStr(OrderGetInteger(ORDER_TYPE));
      double vol    = OrderGetDouble(ORDER_VOLUME_CURRENT);
      double price  = OrderGetDouble(ORDER_PRICE_OPEN);
      double sl     = OrderGetDouble(ORDER_SL);
      double tp     = OrderGetDouble(ORDER_TP);
      string comm   = JsonEscape(OrderGetString(ORDER_COMMENT));

      if(ordWritten > 0) json += ",";
      json += "{"
           +  "\"ticket\":\"" + IntegerToString((long)ticket) + "\","
           +  "\"rawSymbol\":\"" + JsonEscape(sym) + "\","
           +  "\"type\":\"" + tstr + "\","
           +  "\"volume\":" + DoubleToString(vol, 2) + ","
           +  "\"price\":" + DoubleToString(price, digits) + ","
           +  "\"sl\":" + DoubleToString(sl, digits) + ","
           +  "\"tp\":" + DoubleToString(tp, digits) + ","
           +  "\"comment\":\"" + comm + "\""
           +  "}";
      ordWritten++;
   }
   json += "]}";
   return json;
}

//+------------------------------------------------------------------+
//| Per HTTPS POST an Cloudflare Worker senden                       |
//+------------------------------------------------------------------+
void SyncNow(bool force)
{
   if(StringLen(InpAppToken) == 0)
   {
      Print("[EWFiboPilotSync] Bitte InpAppToken in den EA-Eingaben eintragen.");
      return;
   }

   string payload = BuildPayloadJson();
   datetime now = TimeLocal();
   bool idleDue = (now - g_lastSentAt) >= MathMax(300, InpIdleSyncSec);

   if(!force && !g_tradeDirty && !idleDue)
   {
      if(!CheckRefreshRequested())
         return;
   }

   uchar postData[];
   int len = StringToCharArray(payload, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if(len > 0 && postData[len - 1] == 0)
      ArrayResize(postData, len - 1); // Trailing Null-Byte für sauberes JSON entfernen

   uchar  resultData[];
   string resultHeaders;
   string headers = "Content-Type: application/json\r\n"
                  + "X-App-Token: " + InpAppToken + "\r\n";

   ResetLastError();
   int httpCode = WebRequest("POST", InpWorkerUrl, headers, InpTimeoutMs, postData, resultData, resultHeaders);

   if(httpCode == -1)
   {
      int err = GetLastError();
      if(err == 4014)
         Print("[EWFiboPilotSync] FEHLER 4014: URL nicht erlaubt! Bitte in MT5 unter Extras -> Optionen -> Expert Advisors -> 'WebRequest für folgende URLs erlauben' eintragen: https://silber-ew-fibo-pilot.cf-5a7.workers.dev");
      else if(err == 5203)
         Print("[EWFiboPilotSync] FEHLER 5203: HTTPS/TLS-Verbindung unter Wine fehlgeschlagen. Falls dauerhaft -> auf Weg A (Datei-Export) wechseln.");
      else
         Print("[EWFiboPilotSync] WebRequest fehlgeschlagen, Error-Code: ", err);
      return;
   }

   string respBody = CharArrayToString(resultData, 0, WHOLE_ARRAY, CP_UTF8);
   if(httpCode >= 200 && httpCode < 300)
   {
      g_lastPayload = payload;
      g_lastSentAt  = now;
      g_tradeDirty  = false;
      if(force)
         Print("[EWFiboPilotSync] Sync OK (HTTP ", httpCode, "): ", respBody);
   }
   else
   {
      Print("[EWFiboPilotSync] Worker-Fehler HTTP ", httpCode, ": ", respBody);
   }
}

//+------------------------------------------------------------------+
//| Expert initialization / deinitialization / events                |
//+------------------------------------------------------------------+
int OnInit()
{
   int sec = MathMax(5, InpPingSec);
   g_lastTimerTick = TimeLocal();
   EventSetTimer(sec);
   Print("[EWFiboPilotSync] On-Demand Modus gestartet (Ping ", sec, "s, Ruhe-Sync ", InpIdleSyncSec, "s). Ziel: ", InpWorkerUrl);
   SyncNow(true);
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTimer()
{
   int sec = MathMax(5, InpPingSec);
   datetime now = TimeLocal();
   bool wokeFromSleep = (g_lastTimerTick > 0 && (now - g_lastTimerTick) > MathMax(75, sec * 2 + 15));
   g_lastTimerTick = now;
   if(wokeFromSleep)
   {
      Print("[EWFiboPilotSync] Standby/Zeitsprung erkannt -> sofortiger Sync.");
      SyncNow(true);
      return;
   }
   SyncNow(false);
}

// Watchdog für macOS/Wine Standby: falls EventSetTimer nach Ruhezustand aussetzt, weckt OnTick ihn sofort wieder auf
void OnTick()
{
   int sec = MathMax(5, InpPingSec);
   datetime now = TimeLocal();
   if(g_lastTimerTick > 0 && (now - g_lastTimerTick) > MathMax(75, sec * 2 + 15))
   {
      g_lastTimerTick = now;
      EventKillTimer();
      EventSetTimer(sec);
      Print("[EWFiboPilotSync] Timer nach Standby per OnTick neu gestartet -> sofortiger Sync.");
      SyncNow(true);
   }
}

void OnTradeTransaction(const MqlTradeTransaction &trans,
                        const MqlTradeRequest &request,
                        const MqlTradeResult &result)
{
   g_tradeDirty = true;
}
//+------------------------------------------------------------------+
