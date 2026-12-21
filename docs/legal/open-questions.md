# Právní dokumenty – otevřené otázky

Nerozhodnuté otázky k diskusi v týmu. Dokumenty v této složce na ně odkazují značkami `[Q-n]`. Po rozhodnutí doplňte hodnotu do všech dokumentů, smažte značku i otázku.

## Q-3 Zálohy a e-mail provider

- **Zálohy.** Zatím žádné neexistují. Kde budou uložené, zda šifrované, jak často a jak dlouho (DPA Annex II)? Rotace musí odpovídat slibu, že smazaná data zmizí ze záloh do 30 dní. Návrh: denně, šifrovaně, v EU, uchování 30 dní.
- **E-mail provider** pro automatické e-maily z aplikace (ověření e-mailu, reset hesla, faktury). Může to být i Zoho (ZeptoMail), pak stačí jeden DPA.

## Q-4 AI provider pro „naše“ modely

Stejný provider bude pohánět i asistenta na naší landing page.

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

## Q-5 Platby

- Model účtování: paušál, předplacený kredit, post-paid faktura, kombinace?
- Platební brána (Stripe, GoPay, Comgate…)?
- Bude free plán nebo trial? Pokud ano, s jakými limity? ToS už obsahují pravidla pro free plán (§14.3, §17.1); pokud ho nezavedete, smažte je.

ToS jsou zatím napsané obecně s odkazem na ceník.
