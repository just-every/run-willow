ALTER TABLE wl_hiring_email_deliveries ADD COLUMN provider TEXT
 CHECK (provider IN ('development','sendgrid','resend','cloudflare','rer'));
