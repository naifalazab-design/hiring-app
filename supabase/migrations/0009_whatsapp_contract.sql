-- WhatsApp contract: when the contract message was sent to the employee, and when their
-- WhatsApp reply (confirming their details and accepting the contract) was recorded.
alter table employees add column if not exists wa_sent_at timestamptz;
alter table employees add column if not exists agreed_at timestamptz;
