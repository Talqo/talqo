# Data Processing Addendum

_Last updated: [DATE]_

This Data Processing Addendum ("DPA") forms part of the [Terms of Service](terms-of-service.md) between the customer ("Customer") and Bc. Filip Krása, a sole trader with business ID (IČO) 30262313, with registered place of business at Domašov 452, 790 01 Bělá pod Pradědem, Czech Republic ("Talqo"). It applies whenever Talqo processes personal data on the Customer's behalf while providing the Service, and it fulfils the requirements of Article 28 of Regulation (EU) 2016/679 ("GDPR"). Terms not defined here have the meaning given in the GDPR or the Terms. If this DPA conflicts with the Terms on data protection matters, this DPA prevails.

## 1. Roles

1.1 The Customer is the controller of Customer Personal Data, and Talqo is its processor. If the Customer acts as a processor for another controller, Talqo is the Customer's subprocessor, and the Customer is responsible for passing the relevant obligations to its controller.

1.2 "Customer Personal Data" means personal data in Customer Content that Talqo processes on the Customer's behalf, as described in Annex I.

1.3 This DPA does not cover data Talqo processes as a controller, such as account, billing, and support data. That processing is described in the [Privacy Policy](privacy-policy.md).

## 2. Instructions

2.1 Talqo processes Customer Personal Data only on the Customer's documented instructions, unless EU or Member State law requires otherwise. In that case, Talqo informs the Customer before processing unless the law prohibits it. The Customer's instructions are:

- the Terms and this DPA;
- the Customer's configuration of the Service, including Agents, AI providers, MCP servers, and Embeds;
- other written instructions agreed by both parties.

2.2 Talqo informs the Customer if it believes an instruction infringes data protection law.

2.3 Talqo does not use Customer Personal Data to train AI models or for its own purposes. The Customer instructs Talqo to derive aggregated, de-identified statistics about use of the Service (such as token counts, error rates, and response times) to operate and improve the Service. These statistics contain no personal data and no conversation content.

2.4 When the Customer asks Talqo for help, the Customer instructs Talqo to access the Customer Personal Data needed to resolve the request.

## 3. Confidentiality

Talqo ensures that everyone authorised to process Customer Personal Data is bound by confidentiality and accesses data only as described in section 9.5 of the Terms and section 2.4 of this DPA.

## 4. Security

Talqo implements the technical and organisational measures in Annex II. Talqo may update these measures as long as the overall level of protection is not reduced.

## 5. Subprocessors

5.1 The Customer gives general authorisation for Talqo to engage subprocessors. The current subprocessors are listed in Annex III.

5.2 Talqo notifies the Customer of any new or replacement subprocessor at least 30 days in advance by e-mail or in the dashboard. The Customer may object on reasonable data protection grounds within that period. If the parties cannot resolve the objection, the Customer may terminate the affected part of the Service, and Talqo refunds prepaid fees for the period after termination.

5.3 Talqo imposes data protection obligations on each subprocessor that are no less protective than this DPA. Talqo remains responsible to the Customer for its subprocessors.

5.4 **Customer-selected services are not subprocessors.** AI providers the Customer connects with its own credentials, MCP servers, and other endpoints the Customer configures are engaged by the Customer. Talqo transmits data to them only on the Customer's instruction, and the Customer is responsible for having appropriate agreements with them.

## 6. Data subject requests

6.1 Considering the nature of the processing, Talqo helps the Customer respond to requests from data subjects. The Customer can view and delete conversations in the dashboard and delete Agents together with their conversations and knowledge base.

6.2 If Talqo receives a request directly from a data subject relating to Customer Personal Data, it forwards the request to the Customer without undue delay and does not respond itself, except to direct the data subject to the Customer.

## 7. Personal data breaches

7.1 Talqo notifies the Customer without undue delay, and in any case within 48 hours, after becoming aware of a personal data breach affecting Customer Personal Data.

7.2 The notification includes, as far as is then known:

- the nature of the breach;
- the categories and approximate number of data subjects and records concerned;
- the likely consequences;
- the measures taken or proposed.

Talqo provides further information as it becomes available.

7.3 Talqo helps the Customer meet its obligations under Articles 32 to 36 GDPR, including data protection impact assessments and prior consultation, considering the nature of the processing and the information available to Talqo.

## 8. Deletion and return

8.1 At any time, the Customer may export Customer Content or delete it in the dashboard, or ask Talqo to do so.

8.2 When the Terms end, the Customer chooses whether to export Customer Content within 30 days or to have it deleted immediately. Talqo then deletes Customer Personal Data, at the latest 30 days after the Terms end, and removes it from backups within a further 30 days, unless EU or Member State law requires it to be kept.

## 9. Audits

9.1 Talqo makes available all information reasonably necessary to demonstrate compliance with this DPA. This includes answers to reasonable security questionnaires.

9.2 If that information is not sufficient, the Customer may audit Talqo, or have an independent auditor bound by confidentiality do so, under the following conditions:

- no more than once every 12 months, except after a personal data breach or at a supervisory authority's request;
- with at least 30 days' written notice;
- during business hours;
- at the Customer's cost.

## 10. International transfers

Talqo transfers Customer Personal Data outside the European Economic Area only to subprocessors listed in Annex III, and only on the basis of an adequacy decision or the standard contractual clauses adopted by Commission Implementing Decision (EU) 2021/914. Where the standard contractual clauses are required between the parties, Module Two (controller to processor) or Module Three (processor to processor) applies and is incorporated by reference, with these choices:

- clause 7 (docking clause) does not apply;
- clause 9(a): Option 2, general authorisation, with notice as in section 5.2;
- clause 11(a): the optional language does not apply;
- clause 13: the supervisory authority competent for the data exporter;
- clauses 17 and 18: Czech law and the courts of the Czech Republic;
- Annexes I to III of the clauses: Annexes I to III of this DPA.

## 11. Liability and term

Each party's liability under this DPA is governed by section 17 of the Terms, to the extent permitted by the GDPR. This is the one exception to the rule that this DPA prevails over the Terms. This DPA remains in force for as long as Talqo processes Customer Personal Data.

---

## Annex I – Description of the processing

| | |
|---|---|
| **Data subjects** | The Customer's End Users. Individuals whose personal data appears in the Customer's knowledge base or is returned by tools the Customer connects. |
| **Categories of data** | Chat messages written by End Users, and Agent responses. The path of the web page where a message was sent. Conversation identifiers and timestamps. A one-way keyed hash of the End User's IP address, used for abuse prevention and rate limiting. The End User's IP address and browser user agent in network and server logs of Talqo and Cloudflare. Any personal data contained in knowledge base files and in MCP tool inputs and outputs. |
| **Special categories** | Not intended. The Customer must not configure the Service to collect them (section 7.5 of the Terms). |
| **Nature of processing** | Storing data and retrieving it (including searching the knowledge base and generating embeddings). Sending it to the AI provider and MCP servers in use. Generating responses. Displaying conversations and usage to the Customer. |
| **Purpose** | Providing the Service to the Customer. |
| **Duration** | Until the Customer deletes the data or the Agent, or until deletion under section 8. Daily rate-limit counters are kept until the end of the day. Talqo keeps network and server logs for 7 days; Cloudflare keeps its logs according to its data processing terms. |

## Annex II – Technical and organisational measures

- Encryption in transit (HTTPS) for all connections to the Service.
- AI provider credentials encrypted at rest with AES-256-GCM.
- Passwords stored only as Argon2id hashes, and session tokens stored only as hashes.
- The application stores End User IP addresses only as a keyed one-way hash; full IP addresses appear only in network and server logs with limited retention.
- Role-based access control within each Account. The Customer decides who can view conversations and configure Agents.
- Logical separation of Customer data per Account. [Multi-tenant isolation – to be implemented, see open questions.]
- Production access limited to authorised personnel, using individual credentials.
- Rate limiting of chat and sign-in requests.
- Regular backups. [Q-3: backup location, encryption, frequency, and retention.]
- Dependency updates and security fixes applied regularly.

## Annex III – Subprocessors

| Subprocessor | Purpose | Data | Location | Transfer safeguard |
|---|---|---|---|---|
| Contabo GmbH | Infrastructure, database, backups | All Customer Personal Data | European Union (Germany) | Not needed (EU) |
| Cloudflare, Inc. | Network security and content delivery. Terminates HTTPS, so data passes through it unencrypted in its memory. | All Customer Personal Data in transit | Global network; company in the USA | EU-US Data Privacy Framework, standard contractual clauses |
| Zoho Corporation B.V. | E-mail for support requests | Customer Personal Data the Customer includes in support e-mails | European Union (Netherlands, Ireland) | Not needed (EU); access by Zoho group companies outside the EU under standard contractual clauses |
| [Q-4: AI provider for Talqo-provided models] | Generating responses and embeddings, only when the Customer uses Talqo-provided models | Chat messages, page path, knowledge base excerpts | [Q-4] | [Q-4] |
