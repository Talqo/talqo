# Právní dokumenty – otevřené otázky

Podklad k diskusi v týmu. Dokumenty v této složce obsahují značky `[Q-n]` tam, kde čekají na rozhodnutí. Po uzavření otázky doplňte hodnotu do všech dokumentů, smažte značku a otázku zde označte jako rozhodnutou.

Dokumenty nejsou právní rada. Před spuštěním placené služby je nechte zkontrolovat advokátem – hlavně kvůli B2C části.

## Co už je rozhodnuto

- **Rozsah:** dokumenty pokrývají hostovanou službu na talqo.chat (web, docs, dashboard, widget, API). Self-hosted nasazení se řídí jen [LICENSE.md](../../LICENSE.md) a jejich provozovatel je správce svých dat.
- **Sada dokumentů:** Terms of Service, Privacy Policy, Data Processing Addendum (DPA, čl. 28 GDPR). DPA je potřeba, protože pro konverzace návštěvníků e-shopů jsme *zpracovatel* a e-shop je *správce*.
- **Provozovatel:** fyzická osoba (OSVČ).
- **Zákazníci:** podnikatelé i spotřebitelé (B2B + B2C).
- **Model:** sdílená multi-tenant instance se samoregistrací; placené (paušál a/nebo přirážka k tokenům u našich modelů); zákazník může použít i vlastní API klíč (BYOK).
- **Retence konverzací:** do smazání operátorem; po ukončení účtu 30 dní na export, pak smazání, ze záloh do dalších 30 dní.
- **Výchozí podmínky:** min. věk 18; žádné SLA; limit odpovědnosti = poplatky za posledních 12 měsíců (spotřebitelé jen v mezích zákona); změny cen a podmínek 30 dní předem; noví subdodavatelé hlášeni 30 dní předem s právem vypovědět; české právo.
- **Jazyk:** EN + CZ. Česká verze vznikne až po uzavření otázek níže, aby se změny nedělaly dvakrát.
- **Přístup k datům zákazníků:** jen na žádost zákazníka (podpora), kvůli bezpečnosti nebo ze zákona.

## Otevřené otázky

### Q-1 Identifikace provozovatele

Jméno, IČO, adresa sídla (místo podnikání), plátce DPH ano/ne. Patří do všech tří dokumentů – u spotřebitelů jde o povinnou předsmluvní informaci.

K zvážení: OSVČ ručí za závazky celým osobním majetkem. U placené SaaS zpracovávající data třetích stran se běžně volí s.r.o. Dokumenty se tím nezmění, jen identifikace.

### Q-2 Kontaktní e-maily

Draft používá `privacy@talqo.chat`. Existuje? Navrhuji:

- `privacy@talqo.chat` – GDPR žádosti, DPA, incidenty
- `support@talqo.chat` – podpora, reklamace, odstoupení, nahlášení nelegálního obsahu (DSA)

Jedna adresa pro všechno je taky v pořádku; hlavně ať je reálně čtená.

### Q-3 Hosting

Kde poběží server, PostgreSQL a zálohy (Hetzner, AWS/GCP/Azure EU region, CZ hosting…)? Kdo bude posílat transakční e-maily (ověření e-mailu, reset hesla, faktury)? Oba jsou subdodavatelé a musí být v seznamu v DPA a v Privacy Policy. Pokud jde o firmu mimo EU nebo s americkou mateřskou firmou, je potřeba uvést mechanismus přenosu (EU-US Data Privacy Framework nebo SCC).

### Q-4 AI provideři pro „naše“ modely

Přes koho půjdou modely, které nabízíme s přirážkou? Každý je subdodavatel (dostává obsah konverzací). Při výběru ověřte: EU data residency, že API data nepoužívá k tréninku, a jejich retenci (např. 30denní abuse monitoring).

Pozn.: Anthropic nemá embeddingy, k RAG je nutný druhý provider.

### Q-5 Platby

- Model: paušál, předplacený kredit, post-paid faktura, kombinace?
- Platební brána (Stripe, GoPay, Comgate…)?
- Bude free plán nebo trial? Pokud ano, s jakými limity?
- Měna a zda ceny zahrnují DPH (u spotřebitelů musí být cena konečná vč. DPH).

ToS jsou zatím napsané obecně s odkazem na ceník.

### Q-6 Agregované statistiky a trénink

Návrh do dokumentů: **obsah konverzací ani znalostní báze nikdy nepoužíváme k tréninku modelů.** Nejasné je, zda smíme používat agregované/anonymizované metriky (počty tokenů, chybovost, latence) ke zlepšování služby.

- **Ano:** běžná praxe, ale musí být v DPA jako výslovně povolený účel, jinak to jako zpracovatel dělat nesmíme.
- **Ne:** jednodušší a čistší, ale pak nesmíme ani dělat produktovou analytiku nad daty zákazníků.

Dokumenty teď počítají s variantou **„ne“**, dokud tým nerozhodne jinak.

### Q-7 Marketingové e-maily

Budeme zákazníkům posílat novinky? Stávajícím zákazníkům lze posílat novinky o vlastních podobných službách bez souhlasu, s možností odhlášení (§ 7 zák. 480/2004 Sb.). Ostatním jen se souhlasem. Dokumenty teď uvádějí, že posíláme jen provozní e-maily.

### Q-8 Analytika na webu

Žádná / cookieless (Plausible, Umami) / Google Analytics a spol. (vyžaduje cookie lištu se souhlasem). Dokumenty teď uvádějí „žádná“.

### Q-9 Retence serverových logů

Návrh: 30 dní. Musí odpovídat reálnému nastavení hostingu a reverse proxy.

### Q-10 Retence komunikace s podporou

Návrh: 3 roky od posledního kontaktu (obecná promlčecí lhůta).

### Q-11 Lhůta pro ohlášení bezpečnostního incidentu zákazníkovi

Návrh: bez zbytečného odkladu, nejpozději do 48 hodin od zjištění. Zákazník (správce) má sám 72 hodin na ohlášení ÚOOÚ.

### Q-12 AI disclosure ve widgetu

AI Act (čl. 50, účinný od 2. 8. 2026) vyžaduje, aby lidé věděli, že mluví s AI. Widget má výchozí titulek „AI Chat“, ale operátor ho může přepsat na cokoli. Možnosti:

- Nechat to na operátorovi (ToS mu to teď ukládá jako povinnost).
- Přidat do widgetu nevypnutelný štítek „AI“, nebo jednu větu na začátku chatu. Robustnější a odpovídá cíli „defaults must work with zero configuration“.

### Q-13 Rozhodná jazyková verze

Návrh: pro spotřebitele rozhoduje jazyk, ve kterém smlouvu uzavřeli; pro podnikatele angličtina.

## Co dokumenty slibují a kód zatím nedělá

Tyto body je nutné vyřešit před spuštěním placené služby, jinak dokumenty nebudou pravdivé.

1. **Multi-tenance a samoregistrace.** Dnes platí jedna instance = jedna organizace, účty vznikají jen přes pozvánky. Uživatel nemá e-mail.
2. **Evidence souhlasu při registraci.** Uložit verzi ToS, časové razítko a prohlášení podnikatel/spotřebitel, u podnikatele IČO/DIČ. U spotřebitele také výslovný souhlas se zahájením plnění před uplynutím lhůty pro odstoupení (jinak může do 14 dní odstoupit).
3. **Mazání jednotlivých konverzací.** Operátor dnes konverzace jen čte (`GET /conversations`, `GET /conversations/{id}`), smazat je může jen smazáním celého agenta. Bez toho e-shop nesplní žádost návštěvníka o výmaz (čl. 17 GDPR).
4. **Export dat zákazníka.** ToS slibují 30 dní na export po ukončení účtu; export dnes neexistuje.
5. **Automatické smazání tenanta** 30 dní po ukončení účtu a odpovídající rotace záloh.
6. **Čištění expirovaných session.** Mažou se jen příležitostně, když se na ně narazí při čtení (`identity.service.ts`). Session bez dalšího přístupu tak zůstane v DB i s IP adresou a user agentem. Je potřeba periodický úklid.
7. **SSRF na sdílené instanci.** OpenAI-compatible provider povoluje privátní a loopback adresy (viz `ai-provider-configuration.mdx`). Na multi-tenant hostingu by kterýkoli zákazník s oprávněním „Configure AI“ mohl z našeho serveru volat interní síť. Totéž platí pro MCP servery.
8. **Odkazy na dokumenty v UI.** Patička webu, registrace, dashboard.

## Opravy oproti `legal.md` v rootu repa

Původní draft obsahuje tvrzení, která neodpovídají kódu:

- „Talqo's own database does not store the content of these conversations“ – **nepravda**, tabulka `message` ukládá plný text zpráv návštěvníka i odpovědi a k tomu cestu stránky, na které návštěvník je.
- Zmiňuje SSO a e-mail z identity providera – v kódu není.
- „We do not currently offer self-service account deletion“ – **nepravda**, vlastní účet lze smazat (`DELETE` v identity).
- Počítá jen s bezplatným demem, ne s placenou službou a rolí zpracovatele.
