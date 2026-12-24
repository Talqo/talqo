# Právní dokumenty – co udělat před spuštěním

Dokumenty v této složce popisují cílový stav. Dokud tyto body nejsou hotové, dokumenty nejsou pravdivé a nesmí se zveřejnit. Před zveřejněním je navíc nechte zkontrolovat advokátem.

## Provozní úkoly

1. **DPA s Contabo.** Neuzavírá se automaticky: Customer Panel → DPA → „Create new Data Processing Agreement“. Do té doby Contabo předpokládá, že nezpracováváme osobní údaje třetích osob.
2. **Země serveru u Contabo.** Ověřit v panelu a zapsat do Privacy Policy a DPA. Stránka lokací uvádí pod volbou „European Union“ Německo, novější blog Contabo Lauterbourg (Francie).
3. **DPA s Cloudflare.** Je součástí jejich self-serve podmínek; ověřit, že se vztahuje na náš plán.
4. **DPA se Zoho.** Vyžádat e-mailem na legal@zohocorp.com s uvedením EU datacentra.
5. **Schránka `support@talqo.chat`.** Testovacím e-mailem ověřit, že existuje a někdo ji čte.
6. **Rotace logů.** Nastavit reverse proxy tak, aby logy s IP adresami mazala po 7 dnech.
7. **DPH.** Neplátce, který odebírá služby od zahraničních firem (Contabo, Cloudflare, AI provider), se stává identifikovanou osobou. Ověřit s účetním.
8. **Starý draft `legal.md`.** Neverzovaný soubor v lokálních checkoutech obsahuje nepravdivá tvrzení (např. že se konverzace neukládají). Smazat a nepoužívat.
9. **Šifrování mezi Cloudflare a serverem.** Nastavit v Cloudflare SSL/TLS režim „Full (strict)“. DPA Annex II slibuje HTTPS i na tomto úseku.
10. **Postup pro nahlášení nelegálního obsahu.** Kdo hlášení na `support@` vyřizuje, potvrzení přijetí, zdůvodnění rozhodnutí a evidence na 3 roky (ToS §12, Privacy Policy).
11. **AI Act čl. 50(2).** Ověřit, zda a od kdy se na nás vztahuje strojově čitelné označení textu generovaného AI, a případně ho doplnit do odpovědí API. Dokumenty ho zatím neřeší.
12. **Datum účinnosti.** Doplnit `[DATE]` ve všech třech dokumentech při zveřejnění.

## Co dokumenty slibují a kód zatím nedělá

1. **Multi-tenance a samoregistrace.** Dnes platí jedna instance = jedna organizace, účty vznikají jen přes pozvánky.
2. **E-mail u uživatelů a e-mailová oznámení.** Uživatel dnes nemá e-mail. ToS §5.3, §6.5, §19 a DPA §5.2 a §7.1 slibují oznámení e-mailem.
3. **Placení a rušení předplatného.** Ceník, platební brána, předplatné a jeho zrušení v dashboardu (ToS §6, §14.2) zatím neexistují.
4. **Evidence při registraci.** Uložit verzi přijatých ToS a DPA s časovým razítkem, prohlášení o podnikatelském účelu a IČO/DIČ.
5. **Mazání jednotlivých konverzací.** Operátor dnes konverzace jen čte (`GET /conversations`, `GET /conversations/{id}`), smazat je může jen smazáním celého agenta. Bez toho e-shop nesplní žádost návštěvníka o výmaz (čl. 17 GDPR) a DPA §6.1 není pravdivý.
6. **Export a smazání dat zákazníka.** ToS §14.5 a DPA §8 slibují export kdykoli i 30 dní po ukončení účtu a smazání na žádost; export dnes neexistuje.
7. **Automatické smazání organizace** 30 dní po ukončení účtu.
8. **Zálohy.** Zatím neexistují (viz Q-3 v [open-questions.md](open-questions.md)). Rotace musí zajistit, že smazaná data zmizí ze záloh do 30 dní.
9. **Mazání chatů z landing page** po 90 dnech.
10. **Čištění expirovaných session.** Mažou se jen příležitostně, když se na ně narazí při čtení (`identity.service.ts`). Session bez dalšího přístupu zůstane v DB i s IP adresou a user agentem.
11. **AI štítek a upozornění ve widgetu.** ToS §7.3 slibuje, že widget konverzaci označí jako AI (AI Act čl. 50). Operátor dnes může titulek přepsat; na naší landing page widget s titulkem „Talqo“ neříká nic o AI ani o ukládání.
12. **SSRF na sdílené instanci.** OpenAI-compatible provider povoluje privátní a loopback adresy (viz `ai-provider-configuration.mdx`). Na multi-tenant hostingu by kterýkoli zákazník s oprávněním „Configure AI“ mohl z našeho serveru volat interní síť. Totéž platí pro MCP servery.
13. **Právní informace v UI.** Patička webu, registrace, pozvánky, dashboard a docs – podrobně v [ui-requirements.md](ui-requirements.md).
