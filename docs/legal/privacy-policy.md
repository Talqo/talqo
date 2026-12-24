# Privacy Policy

_Last updated: [DATE]_

## 1. Who we are

The controller of the personal data described in this policy is Bc. Filip Krása, a sole trader with business ID (IČO) 30262313, with registered place of business at Domašov 452, 790 01 Bělá pod Pradědem, Czech Republic ("Talqo", "we", "us").

For any privacy question or request, contact [support@talqo.chat](mailto:support@talqo.chat). We are not required to appoint a data protection officer.

## 2. Which data this policy covers

This policy covers data we decide how to use: data about visitors to talqo.chat and its documentation, people who chat with the Talqo assistant on our own website, our customers, and their invited users.

It does **not** cover:

- **Chats on our customers' websites.** If you chatted with an AI assistant on a business's website, that business is the controller of your conversation. We process it only on the business's behalf under our [Data Processing Addendum](data-processing-addendum.md). To exercise your rights, contact the business directly. If you contact us instead, we will forward your request to it. The only exception are the server logs we keep to secure our own infrastructure (section 3). See section 9.
- **Self-hosted deployments.** Anyone may run the open-source Talqo software on their own servers. We have no access to those deployments, and whoever runs them is the controller.

## 3. What we collect, why, and for how long

| Activity | Data | Purpose and legal basis (GDPR Art. 6(1)) | Retention |
|---|---|---|---|
| Any request to talqo.chat or its subdomains (website, documentation, dashboard, chat widget, API) | IP address, browser user agent, requested URL, time, in the logs of our server and of Cloudflare | Delivering the Service, security, and abuse prevention; legitimate interest (f) | 7 days on our server; Cloudflare keeps its logs according to its data processing terms |
| Chatting with the assistant on talqo.chat | Your messages and the assistant's responses, the path of the page you were on, and a keyed one-way hash of your network address | Answering your questions about Talqo, and reading conversations to improve the assistant's answers and our product; legitimate interest (f) | 90 days, then deleted from backups within a further 30 days |
| Your account | Name or username, e-mail address, password hash, role and permissions, invitations, record of accepting the Terms | Providing the Service; contract (b) | While your Account exists, then 30 days (section 14.5 of the [Terms](terms-of-service.md)), then deleted from backups within a further 30 days |
| Signed-in sessions | Hashed session token, IP address, browser user agent, creation and expiry time | Keeping you signed in and detecting account misuse; contract (b), legitimate interest (f) | Until you sign out or the session expires (7 days) |
| Billing | Name or company name, business and VAT ID, billing address, invoices, payment status. Card details are handled by our payment processor and never stored by us. | Billing; contract (b) and legal obligation (c) under Czech tax and accounting law | As long as tax and accounting law requires, up to 10 years |
| Usage metering | Number of tokens, AI provider and model, time, per conversation | Billing usage-based fees and showing your usage; contract (b) | While your Account exists, and for billing purposes as above |
| Service statistics | Usage metadata of all customers (token counts, error rates, response times), never conversation or knowledge base content | Operating and improving the Service; legitimate interest (f) | We keep only the aggregated results, which identify no person |
| Support | Your messages and our replies | Answering your request; contract (b), legitimate interest (f) | 3 years after the last contact |
| Service e-mails | E-mail address | Account, security, billing, and legal notices; contract (b) | While your Account exists |
| Reports of illegal content | Reporter's name and e-mail address, the report, our decision | Handling reports under the EU Digital Services Act; legal obligation (c) | 3 years after the decision |

**Our legitimate interests** are:

- keeping the Service available and secure, and preventing abuse (server logs, rate limiting, session data);
- answering questions from people interested in Talqo, and learning from those conversations which answers are wrong or missing, so we can fix the assistant and the product;
- handling support requests efficiently;
- knowing how the Service is used, so we can keep it running and improve it.

**Where the data comes from.** We collect data directly from you, except when a customer invites you: the inviting administrator gives us your name or username and e-mail address.

**Is providing data required?** Account and billing data are required to conclude and perform the contract; without them we cannot provide the Service. Chatting with the assistant and contacting support are voluntary.

We do not use analytics or advertising tools, and we do not send marketing e-mails.

We do not sell personal data, and we do not use it for advertising or to train AI models.

## 4. Cookies and browser storage

**On talqo.chat**, the website sets no cookies. Our network provider Cloudflare may set strictly necessary security cookies (such as `__cf_bm`) to tell people from bots.

None of the storage below is used to track you or shared with anyone. Each item serves a feature you use, so no consent is needed (Directive 2002/58/EC, Art. 5(3)). We use no other cookies or storage.

| Where | What | Kept until | Why |
|---|---|---|---|
| Dashboard | `session` cookie | You sign out or it expires (7 days) | Keeps you signed in |
| Dashboard | Chosen language and colour theme (local storage) | You clear browser data | Remembers settings you chose |
| Documentation | Chosen colour theme (local storage) | You clear browser data | Remembers a setting you chose |
| Chat widget | Conversation credential, briefly any message still being sent (local storage) | You clear browser data | Continues the chat you started across pages and visits |
| Chat widget | Whether the chat window is open (local storage) | You clear browser data | Keeps the window as you left it when you move to another page |
| Chat widget | The message being answered while you move to another page, with its conversation credential (session storage) | The answer finishes or you close the tab | Delivers the answer to a message you sent |
| Chat widget | Size of the chat window (session storage) | You close the tab | Keeps the size you set |

Website operators using Talqo should mention the widget's storage in their own cookie notice.

## 5. Who receives the data

We share personal data only with service providers that process it on our instructions:

| Provider | Purpose | Location | Transfer safeguard |
|---|---|---|---|
| Contabo GmbH | Servers and database | European Union (Germany) | Not needed (EU) |
| Cloudflare, Inc. | Network security and content delivery for talqo.chat and its subdomains | Global network; company in the USA | EU-US Data Privacy Framework, standard contractual clauses |
| [Q-4: AI provider] | Generating responses of the assistant on talqo.chat | [Q-4] | [Q-4] |
| Zoho Corporation B.V. | E-mail for support and privacy requests | European Union (Netherlands, Ireland) | Not needed (EU); access by Zoho group companies outside the EU under standard contractual clauses |
| [Q-3: e-mail provider] | Sending automated service e-mails | [Q-3] | [Q-3] |
| [Q-5: payment processor] | Processing payments | [Q-5] | [Q-5] |

We may also disclose data to authorities when the law requires it, or to protect our rights in legal proceedings.

## 6. Transfers outside the EU

If a provider processes data outside the European Economic Area, we rely on an adequacy decision of the European Commission (including the EU-US Data Privacy Framework for certified US companies) or on the European Commission's standard contractual clauses. You can ask us for a copy of the relevant safeguards.

## 7. Security

We protect data in transit with HTTPS. We store passwords only as Argon2id hashes, store session tokens only as hashes, and encrypt AI provider credentials with AES-256-GCM. Access to production systems is limited to people who need it. No system is perfectly secure. If a personal data breach is likely to put your rights at high risk, we will inform you without undue delay.

## 8. Your rights

Under the GDPR, you have the right to:

- access your data and receive a copy;
- correct inaccurate data;
- erase your data;
- restrict processing;
- receive your data in a portable format;
- withdraw consent at any time, without affecting earlier processing.

**Right to object.** You may object at any time to processing based on our legitimate interests (section 3), including the reading of your conversations with the assistant on talqo.chat. We will then stop, unless we have compelling legitimate grounds or need the data for legal claims.

Contact [support@talqo.chat](mailto:support@talqo.chat) to exercise these rights. You can delete your own user account in the dashboard, unless you are your Account's administrator; administrators can ask us. We reply within one month. We may ask you to verify your identity.

We do not link chats with the assistant on talqo.chat to a name or account. To exercise your rights for such a chat, tell us roughly when it took place and what you wrote, so we can find it. If we cannot identify your conversation, we will tell you (GDPR Art. 11).

You may also lodge a complaint with a supervisory authority. In the Czech Republic, this is the Office for Personal Data Protection (Úřad pro ochranu osobních údajů, [www.uoou.gov.cz](https://www.uoou.gov.cz)).

We do not make decisions about you based solely on automated processing that have legal or similarly significant effects.

## 9. For visitors chatting with a Talqo-powered assistant on another website

When you use a chat assistant on a website that uses the hosted Talqo service:

- The website operator is the controller and decides why your conversation is processed. Its privacy notice applies.
- We store your messages, the assistant's responses, and the path of the page you were on when you sent each message on the operator's behalf. We keep them until the operator deletes them. If the operator closes its account, we delete them within 30 days, and from backups within a further 30 days.
- The operator can read your conversations in its dashboard.
- Your messages are sent to the AI provider chosen by the operator to generate a response.
- For abuse and rate-limit protection, we store a keyed one-way hash of your network address (your IPv4 address, or the network prefix of an IPv6 address) with the conversation.
- Separately, our server and Cloudflare log your IP address to secure the Service. We are the controller for these logs (section 3) and keep them for 7 days on our server; Cloudflare keeps its logs according to its data processing terms.
- Exercise your rights with the website operator. If you contact us, we will pass your request to the operator.

## 10. Children

The Service is intended for adults. We do not knowingly collect data from children. If you believe a child has given us personal data, contact us and we will delete it.

## 11. Changes

We will update this policy when our processing changes and change the "Last updated" date. We will notify customers of material changes by e-mail or in the dashboard before they take effect.
