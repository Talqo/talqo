# Právní dokumenty – otevřené otázky

Podklad k diskusi v týmu. Dokumenty v této složce obsahují značky `[Q-n]` tam, kde čekají na rozhodnutí. Po uzavření otázky doplňte hodnotu do všech dokumentů, smažte značku a otázku přesuňte mezi rozhodnuté.

Dokumenty nejsou právní rada. Před spuštěním placené služby je nechte zkontrolovat advokátem.

## Co už je rozhodnuto

- **Rozsah:** dokumenty pokrývají hostovanou službu na talqo.chat (web, docs, dashboard, widget, API). Self-hosted nasazení se řídí jen [LICENSE.md](../../LICENSE.md) a jejich provozovatel je správce svých dat.
- **Sada dokumentů:** Terms of Service, Privacy Policy, Data Processing Addendum (DPA, čl. 28 GDPR). Pro konverzace návštěvníků e-shopů jsme *zpracovatel* a e-shop je *správce*.
- **Provozovatel:** Bc. Filip Krása, OSVČ, IČO 30262313, sídlo Domašov 452, 790 01 Bělá pod Pradědem (podle ARES k 10. 12. 2026). Není plátce DPH, takže ToS §6.3 uvádí, že DPH neúčtujeme. Adresa sídla bude veřejně v dokumentech; pokud jde o bydliště, zvažte virtuální sídlo. OSVČ ručí za závazky celým osobním majetkem; u placené SaaS zpracovávající data třetích stran se běžně volí s.r.o.
- **DPH při nákupu služeb ze zahraničí:** neplátce, který odebírá služby od Contabo, Cloudflare nebo AI providera ze zahraničí, se stává identifikovanou osobou a musí z nich odvádět DPH. Ověřte s účetním.
- **Zákazníci:** jen podnikatelé (B2B). Spotřebitelská ustanovení nejsou potřeba, dokumenty jsou jen anglicky.
- **Model:** sdílená multi-tenant instance se samoregistrací; placené (paušál a/nebo přirážka k tokenům u našich modelů); zákazník může použít i vlastní API klíč (BYOK).
- **Hosting:** Contabo GmbH, region EU (Německo).
- **Cloudflare:** proxy a CDN. Dnes jde přes Cloudflare nejen `www.talqo.chat`, ale i `preview.talqo.chat` (dashboard, widget, API) a `docs.talqo.chat` (ověřeno hlavičkami `Server: cloudflare` a `CF-RAY`). Cloudflare ukončuje HTTPS a obsah chatů tak prochází jeho pamětí, proto je v DPA veden jako subdodavatel.
- **Kontakt:** jediná adresa `support@talqo.chat` pro podporu, GDPR žádosti, DPA, incidenty a nahlášení nelegálního obsahu (DSA). Pošta domény běží přes Zoho Mail EU (MX `mx.zoho.eu`, ověřeno 21. 12. 2026), Zoho je proto v Privacy Policy mezi příjemci. **Před zveřejněním ověřte testovacím e-mailem, že schránka existuje a někdo ji čte.** Vyžádejte si od Zoho DPA (podle jejich GDPR stránky e-mailem na legal@zohocorp.com s uvedením EU datacentra).
- **Analytika:** žádná. Landing page nenastavuje cookies ani nenačítá analytické skripty (ověřeno 10. 12. 2026). Cloudflare může nastavit bezpečnostní cookies (`__cf_bm`), které jsou nezbytné.
- **Marketingové e-maily:** zatím žádné.
- **Statistiky:** ano, jen agregované a de-identifikované (počty tokenů, chybovost, latence). Obsah konverzací se nikdy nepoužívá k tréninku.
- **Konverzace z naší landing page:** čteme je kvůli zlepšování asistenta a produktu (oprávněný zájem). Návštěvník nic nepodepisuje ani neodsouhlasuje; stačí upozornění přímo v chatu (AI, ukládání, odkaz na Privacy Policy s dobou uchování) – viz implementační mezery.
- **Přístup k datům zákazníků:** když zákazník požádá o pomoc, smíme se podívat na jeho agenty, konfiguraci a konverzace. Jinak jen kvůli bezpečnosti nebo ze zákona.
- **Retence konverzací zákazníků:** do smazání operátorem; po ukončení účtu 30 dní na export, pak smazání, ze záloh do dalších 30 dní.
- **AI disclosure:** widget musí konverzaci viditelně označit jako AI (viz implementační mezery).
- **Výchozí podmínky:** min. věk 18; žádné SLA; limit odpovědnosti = poplatky za posledních 12 měsíců; změny cen a podmínek 30 dní předem; noví subdodavatelé hlášeni 30 dní předem s právem vypovědět; české právo, soudy podle sídla provozovatele.

## Otevřené otázky

### Q-3 Hosting – zbývající kroky a e-mail provider

- **Uzavřít DPA s Contabo.** Neuzavírá se automaticky: Customer Panel → DPA → „Create new Data Processing Agreement“. Podle obchodních podmínek Contabo do té doby předpokládá, že nezpracováváme osobní údaje třetích osob.
- **Ověřit skutečnou lokalitu serveru v panelu.** Stránka lokací uvádí pět datacenter v Německu pod volbou „European Union“, ale novější blog Contabo uvádí jako EU hub Lauterbourg (Francie). Obojí je EU; do dokumentů patří skutečná země.
- **Cloudflare DPA.** Je součástí jejich self-serve podmínek; ověřit, že se vztahuje na náš plán.
- **Zálohy.** Kde jsou uložené, zda jsou šifrované a jak často se dělají (DPA Annex II). Rotace musí odpovídat slibu, že smazaná data zmizí ze záloh do 30 dní.
- **E-mail provider** pro automatické e-maily z aplikace (ověření e-mailu, reset hesla, faktury), až bude potřeba. Může to být i Zoho (ZeptoMail), pak stačí jeden DPA.

### Q-4 AI provider pro „naše“ modely

**OpenCode Go je vyloučený.** Jeho podmínky (Anomaly Innovations, Inc., USA) povolují jen „own internal use, and not on behalf of or for the benefit of any third party“ a zakazují přeprodej. Služba je určená pro provoz coding agentů, má limity za 5 h, týden i měsíc a nemá DPA. Nulová retence navíc platí jen pro část modelů.

**Kandidát: OpenRouter** (OpenRouter, Inc., USA):

- Podmínky počítají s tím, že modely zabudujeme do vlastního produktu. Zakazují ale „reselling API access to Models“, proto si přirážku na tokeny nechte od OpenRouteru písemně potvrdit.
- Mají DPA pro komerční použití, je součástí jejich podmínek.
- Prompty ve výchozím stavu neukládají. Zapněte „ZDR only“ a zakažte poskytovatele, kteří trénují na datech.
- EU data residency nenabízí. Data půjdou k poskytovatelům modelů v USA nebo jinde; poskytovatele v Číně nepovolujte (přenos by vyžadoval posouzení dopadu, které neobstojí).

**Meta Muse:**

- Tier Contributor trénuje na datech a zakazuje posílat osobní údaje, takže je pro chaty nepoužitelný.
- Tier Standard netrénuje, ale ZDR je jen na vyžádání přes obchod.
- Muse Spark Open (open weights, i přes OpenRouter) vyžaduje v produktu text „Built with Muse Spark Open“. Informace o Metě jsou ze sekundárních zdrojů; před použitím ověřte jejich oficiální podmínky.

Stejný provider bude pohánět i asistenta na naší landing page.

### Q-5 Platby

- Model: paušál, předplacený kredit, post-paid faktura, kombinace?
- Platební brána (Stripe, GoPay, Comgate…)?
- Bude free plán nebo trial? Pokud ano, s jakými limity?

ToS jsou zatím napsané obecně s odkazem na ceník.

### Q-9 Retence serverových logů

Návrh: 30 dní. Musí odpovídat reálnému nastavení serveru, reverse proxy a Cloudflare.

### Q-10 Retence komunikace s podporou

Návrh: 3 roky od posledního kontaktu (obecná promlčecí lhůta).

### Q-11 Lhůta pro ohlášení bezpečnostního incidentu zákazníkovi

Návrh: bez zbytečného odkladu, nejpozději do 48 hodin od zjištění. Zákazník (správce) má sám 72 hodin na ohlášení ÚOOÚ.

### Q-14 Retence konverzací s asistentem na naší landing page

Na `talqo.chat` běží živý widget z `preview.talqo.chat`. Konverzace s ním jsou naše vlastní data (jsme správce), ne data zákazníka. Návrh: 90 dní, pak automaticky smazat. Vyžaduje mazací job (viz implementační mezery).

### Q-15 Minimální limit odpovědnosti

ToS §17.1 omezuje odpovědnost na poplatky za posledních 12 měsíců. Na free plánu nebo v trialu by to byla nula, což by soud mohl považovat za faktické vyloučení odpovědnosti a zákazník by to v procurementu odmítl. Návrh: vyšší z obou částek – poplatky za 12 měsíců, nebo pevná částka 25 000 Kč.

## Co dokumenty slibují a kód zatím nedělá

Tyto body je nutné vyřešit před spuštěním placené služby, jinak dokumenty nebudou pravdivé.

1. **Multi-tenance a samoregistrace.** Dnes platí jedna instance = jedna organizace, účty vznikají jen přes pozvánky. Uživatel nemá e-mail.
2. **Evidence při registraci.** Uložit verzi přijatých ToS s časovým razítkem, prohlášení o podnikatelském účelu a IČO/DIČ.
3. **Mazání jednotlivých konverzací.** Operátor dnes konverzace jen čte (`GET /conversations`, `GET /conversations/{id}`), smazat je může jen smazáním celého agenta. Bez toho e-shop nesplní žádost návštěvníka o výmaz (čl. 17 GDPR) a DPA §6.1 není pravdivý.
4. **Export a smazání dat zákazníka.** ToS §14.5 a DPA §8 slibují export kdykoli i 30 dní po ukončení účtu a smazání na žádost; export dnes neexistuje.
5. **Automatické smazání tenanta** 30 dní po ukončení účtu a odpovídající rotace záloh.
6. **Retence konverzací na landing page** podle Q-14 – mazací job.
7. **Čištění expirovaných session.** Mažou se jen příležitostně, když se na ně narazí při čtení (`identity.service.ts`). Session bez dalšího přístupu tak zůstane v DB i s IP adresou a user agentem.
8. **AI štítek ve widgetu.** Výchozí titulek je „AI Chat“, ale operátor ho může přepsat. AI Act (čl. 50, účinný od 2. 8. 2026) vyžaduje, aby lidé věděli, že mluví s AI. ToS §7.3 slibuje, že widget konverzaci označí – potřeba nevypnutelný štítek nebo úvodní větu. Spolu s tím volitelný odkaz na zásady ochrany osobních údajů webu (nastavení vzhledu embedu), aby návštěvník dostal informace podle čl. 13 GDPR už v chatu. Na naší landing page dnes widget s titulkem „Talqo“ neříká nic o AI ani o ukládání.
9. **SSRF na sdílené instanci.** OpenAI-compatible provider povoluje privátní a loopback adresy (viz `ai-provider-configuration.mdx`). Na multi-tenant hostingu by kterýkoli zákazník s oprávněním „Configure AI“ mohl z našeho serveru volat interní síť. Totéž platí pro MCP servery.
10. **Právní informace v UI.** Patička webu, registrace, pozvánky, dashboard a docs – podrobně v [ui-requirements.md](ui-requirements.md).

## Opravy oproti starému draftu `legal.md`

Starší draft `legal.md` existuje jen jako neverzovaný soubor v lokálních checkoutech, v repu není. Nepoužívejte ho – obsahuje tvrzení, která neodpovídají kódu:

- „Talqo's own database does not store the content of these conversations“ – **nepravda**, tabulka `message` ukládá plný text zpráv návštěvníka i odpovědi a k tomu cestu stránky, na které návštěvník je.
- Zmiňuje SSO a e-mail z identity providera – v kódu není.
- „We do not currently offer self-service account deletion“ – **nepravda**, vlastní účet lze smazat (`DELETE` v identity).
- Počítá jen s bezplatným demem, ne s placenou službou a rolí zpracovatele.
