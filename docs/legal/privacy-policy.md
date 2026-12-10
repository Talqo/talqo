# Privacy Policy

_Last updated: [DATE]_

## 1. Who we are

The controller of the personal data described in this policy is [Q-1: full name], business ID (IČO) [Q-1], with registered place of business at [Q-1: address], Czech Republic ("Talqo", "we", "us").

For any privacy question or request, contact [Q-2: privacy@talqo.chat]. We are not required to appoint a data protection officer.

## 2. Which data this policy covers

This policy covers data we decide how to use: data about visitors to talqo.chat, our customers, and their invited users.

It does **not** cover:

- **Chats on websites that use Talqo.** If you chatted with an AI assistant on a business's website, that business is the controller of your conversation. We process it only on the business's behalf under our [Data Processing Addendum](data-processing-addendum.md). To exercise your rights, contact the business directly. If you contact us instead, we will forward your request to it. See section 9.
- **Self-hosted deployments.** Anyone may run the open-source Talqo software on their own servers. We have no access to those deployments, and whoever runs them is the controller.

## 3. What we collect, why, and for how long

| Activity | Data | Purpose and legal basis (GDPR Art. 6(1)) | Retention |
|---|---|---|---|
| Visiting talqo.chat and documentation | IP address, browser user agent, requested URL, time | Security and abuse prevention; legitimate interest (f) | [Q-9: 30 days] |
| Your account | Name or username, e-mail address, password hash, role and permissions, invitations, ToS acceptance record | Providing the Service; contract (b) | While your Account exists, then 30 days (section 13.5 of the [Terms](terms-of-service.md)) |
| Signed-in sessions | Hashed session token, IP address, browser user agent, creation and expiry time | Keeping you signed in and detecting account misuse; contract (b), legitimate interest (f) | Until you sign out or the session expires (7 days) |
| Billing | Name or company name, business and VAT ID, billing address, invoices, payment status. Card details are handled by our payment processor and never stored by us. | Billing; contract (b) and legal obligation (c) under Czech tax and accounting law | As long as tax and accounting law requires, up to 10 years |
| Usage metering | Number of tokens, AI provider and model, time, per conversation | Billing usage-based fees and showing your usage; contract (b) | While your Account exists, and for billing purposes as above |
| Support | Your messages and our replies | Answering your request; contract (b), legitimate interest (f) | [Q-10: 3 years] after the last contact |
| Service e-mails | E-mail address | Account, security, billing, and legal notices; contract (b) | While your Account exists |
| [Q-7: Product news] | E-mail address | Sending news about the Service; legitimate interest (f) for existing customers, otherwise consent (a). You can unsubscribe in every e-mail. | Until you unsubscribe |

We do not use analytics or advertising tools on talqo.chat. [Q-8]

We do not sell personal data, and we do not use it for advertising or to train AI models.

## 4. Cookies and browser storage

**On talqo.chat** we set one strictly necessary cookie, `session`, when you sign in. It keeps you signed in and is deleted when you sign out or it expires. No consent is needed for strictly necessary cookies, and we use no other cookies.

**On websites using the Talqo widget**, the widget stores a conversation credential, and briefly any message still being sent, in the browser's local storage. This allows the chat to continue across pages. It is strictly necessary for the chat that the visitor started. The website operator should mention it in its own cookie notice.

## 5. Who receives the data

We share personal data only with service providers that process it on our instructions:

| Provider | Purpose | Location | Transfer safeguard |
|---|---|---|---|
| [Q-3: hosting provider] | Servers, database, backups | [Q-3] | [Q-3] |
| [Q-3: e-mail provider] | Sending service e-mails | [Q-3] | [Q-3] |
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
- object to processing based on legitimate interest, including at any time to direct marketing;
- withdraw consent at any time, without affecting earlier processing.

Contact [Q-2] to exercise these rights. You can delete your own user account in the dashboard. We reply within one month. We may ask you to verify your identity.

You may also lodge a complaint with a supervisory authority. In the Czech Republic, this is the Office for Personal Data Protection (Úřad pro ochranu osobních údajů, [www.uoou.gov.cz](https://www.uoou.gov.cz)).

We do not make decisions about you based solely on automated processing that have legal or similarly significant effects.

## 9. For visitors chatting with a Talqo-powered assistant

When you use a chat assistant on a website that uses the hosted Talqo service:

- The website operator is the controller and decides why your conversation is processed. Its privacy notice applies.
- We store your messages, the assistant's responses, and the path of the page you were on when you sent each message on the operator's behalf. We keep them until the operator deletes them or closes its account.
- Your messages are sent to the AI provider chosen by the operator to generate a response.
- For abuse and rate-limit protection, we derive a one-way keyed hash from your IP address. We do not store the IP address itself for chats.
- Exercise your rights with the website operator. If you contact us, we will pass your request to the operator.

## 10. Children

The Service is intended for adults. We do not knowingly collect data from children. If you believe a child has given us personal data, contact us and we will delete it.

## 11. Changes

We will update this policy when our processing changes and change the "Last updated" date. We will notify customers of material changes by e-mail or in the dashboard before they take effect.
