CREATE TABLE "instance_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"close_sign_up_after_first_account" boolean NOT NULL,
	"first_account_claimed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
