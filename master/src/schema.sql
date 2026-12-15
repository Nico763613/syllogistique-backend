-- SYLLOGISTIQUE MASTER — étape 1 : accès propriétaire et journal d'audit
create table if not exists master_admins (
  id            bigserial primary key,
  email         text not null unique,
  password_hash text not null,
  totp_secret   text,
  totp_enabled  boolean not null default false,
  failed_logins int not null default 0,
  locked_until  timestamptz,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz
);
create table if not exists master_recovery_codes (
  id        bigserial primary key,
  admin_id  bigint not null references master_admins(id) on delete cascade,
  code_hash text not null,
  used_at   timestamptz
);
create table if not exists master_audit_log (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  admin_id   bigint,
  action     text not null,
  detail     text,
  ip         text
);
create index if not exists master_audit_log_at on master_audit_log (at desc);

-- Étape 2 : clients et licences
create table if not exists master_settings (
  key   text primary key,
  value text not null
);
create table if not exists master_clients (
  id           bigserial primary key,
  name         text not null,
  contact_name text,
  email        text,
  phone        text,
  country      text,
  brand_color  text,
  logo_url     text,
  notes        text,
  status       text not null default 'actif',
  created_at   timestamptz not null default now()
);
create table if not exists master_licenses (
  id              bigserial primary key,
  client_id       bigint not null references master_clients(id) on delete cascade,
  code_hash       text not null unique,
  code_hint       text not null,
  plan            text not null default 'standard',
  max_devices     int not null default 50,
  permanent       boolean not null default false,
  expires_at      timestamptz,
  status          text not null default 'PENDING',
  instance_id     text,
  instance_url    text,
  instance_key_hash text,
  app_version     text,
  activated_at    timestamptz,
  last_check_at   timestamptz,
  last_check_ip   text,
  status_reason   text,
  created_at      timestamptz not null default now()
);
create index if not exists master_licenses_client on master_licenses (client_id);

-- Étape 3 : appareils remontés par les installations
create table if not exists master_devices (
  id            bigserial primary key,
  license_id    bigint not null references master_licenses(id) on delete cascade,
  device_id     text not null,
  name          text,
  last_seen_at  timestamptz,
  blocked       boolean not null default false,
  disconnect_requested boolean not null default false,
  unique (license_id, device_id)
);

-- Modules activés par licence (liste séparée par des virgules ; COMMERCIAL = Caisse et Ventes)
alter table master_licenses add column if not exists modules text not null default 'COMMERCIAL';

-- Paiement confirmé : le logo personnalisé du client n'est transmis qu'après confirmation (licences existantes = confirmé)
alter table master_licenses add column if not exists payment_confirmed boolean not null default true;

-- Logo du client envoyé depuis le Master (image réduite, servie publiquement sous /logo/<id>.png)
create table if not exists master_client_logos (client_id bigint primary key references master_clients(id) on delete cascade, data text not null, updated_at timestamptz not null default now());

-- Signalements remontés par les installations (problèmes signalés par les utilisateurs et erreurs serveur)
create table if not exists master_reports (
  id          bigserial primary key,
  license_id  bigint not null references master_licenses(id) on delete cascade,
  remote_id   text not null,
  user_name   text,
  role        text,
  screen      text,
  message     text,
  context     text,
  status      text not null default 'NEW',
  reported_at timestamptz not null default now(),
  unique (license_id, remote_id)
);

-- Journal des envois d'e-mails remontés par les installations (statut et raison d'échec)
create table if not exists master_mails (
  id         bigserial primary key,
  license_id bigint not null references master_licenses(id) on delete cascade,
  remote_id  text not null,
  at         timestamptz not null default now(),
  recipient  text,
  subject    text,
  status     text not null,
  error      text,
  message    text,
  unique (license_id, remote_id)
);

-- Classement des clients en dossiers et sous-dossiers (facultatif)
alter table master_clients add column if not exists folder text;
alter table master_clients add column if not exists subfolder text;

-- Phase 1 : échéancier et paiements (ajouts uniquement ; la durée de la licence reste distincte de la fréquence de paiement)
alter table master_licenses add column if not exists pay_frequency text not null default 'MENSUEL';
alter table master_licenses add column if not exists pay_amount bigint not null default 0;
alter table master_licenses add column if not exists currency text not null default 'GNF';
alter table master_licenses add column if not exists tolerance_days int not null default 15;
create table if not exists master_payments (
  id           bigserial primary key,
  license_id   bigint not null references master_licenses(id) on delete cascade,
  due_date     date not null,
  amount       bigint not null,
  status       text not null default 'DUE',   -- DUE = attendu ; PAID = confirmé par le Master Admin
  paid_at      timestamptz,
  method       text,
  reference    text,
  confirmed_by bigint references master_admins(id),
  created_at   timestamptz not null default now()
);
create index if not exists master_payments_due on master_payments (status, due_date);
create index if not exists master_payments_lic on master_payments (license_id);
-- Rappels réellement envoyés (un par échéance et par étape) : sert à ne jamais envoyer deux fois
create table if not exists master_reminders (
  payment_id bigint not null references master_payments(id) on delete cascade,
  step       text not null,
  sent_at    timestamptz not null default now(),
  channels   text,
  primary key (payment_id, step)
);

-- Contrats : durée fixe (ex. 12 mois) dont le temps restant diminue ; 0 = abonnement sans durée de contrat (prolongé à chaque paiement confirmé)
alter table master_licenses add column if not exists contract_months int not null default 0;
alter table master_licenses add column if not exists contract_start date;

-- Charges techniques de SYLLOGISTIQUE (Render, base de données, domaine…) avec alerte avant l'échéance
create table if not exists master_charges (
  id           bigserial primary key,
  name         text not null,
  provider     text,
  amount       bigint not null default 0,
  currency     text not null default 'GNF',
  frequency    text not null default 'MENSUEL',
  next_due     date not null,
  remind_days  int not null default 7,
  active       boolean not null default true,
  last_paid_at timestamptz,
  note         text,
  created_at   timestamptz not null default now()
);
create table if not exists master_charge_reminders (
  charge_id bigint not null references master_charges(id) on delete cascade,
  due_date  date not null,
  step      text not null,
  sent_at   timestamptz not null default now(),
  channels  text,
  primary key (charge_id, due_date, step)
);

-- Mes abonnés : applications commerciales raccordées (boulangeries, boutiques…), chacune avec sa propre base.
-- Le Master lit seulement un aperçu (comptes, dernières connexions, activité) par une fonction de lecture installée
-- dans la base du client et protégée par une clé propre à ce client (dérivée de MASTER_LINK_SECRET, jamais stockée ici).
create table if not exists master_subscribers (
  id             bigserial primary key,
  slug           text not null unique,
  name           text not null,
  business_type  text not null default 'Commerce',
  city           text,
  app_url        text not null,
  shop_url       text,
  db_url         text,
  db_public_key  text,
  plan           text not null default 'Essai',
  sub_status     text not null default 'A_DEFINIR',
  sub_start      date,
  sub_end        date,
  monthly_price  bigint not null default 0,
  currency       text not null default 'GNF',
  manager_name   text,
  manager_phone  text,
  source         text not null default 'MASTER',
  note           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
-- Les deux établissements qui ont déjà reçu leur lien (adresses et bases réelles, données lues en direct après raccordement)
insert into master_subscribers(slug, name, business_type, app_url, shop_url, db_url, db_public_key, plan, sub_status, manager_name, source) values
  ('pain-dore', 'Pain Doré', 'Boulangerie-pâtisserie', 'https://syl-boulangerie-demo.nabysy10.workers.dev/', 'https://syl-boulangerie-demo.nabysy10.workers.dev/commande/',
   'https://znvpuoaeehdjfsqbrdxk.supabase.co', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpudnB1b2FlZWhkamZzcWJyZHhrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU5OTM3ODMsImV4cCI6MjExMTU2OTc4M30.K1fzAjw-8aQg5ZIlcxSSUYHhYpZqIr7MsIebkVbgU78',
   'Essai', 'ESSAI', 'M. François', 'MASTER'),
  ('eternel-delice', 'Éternel Délice', 'Boulangerie-pâtisserie', 'https://eternel-delice.nabysy10.workers.dev/', null,
   'https://okmlsacsrhbnainwxbqs.supabase.co', 'sb_publishable_I3oUMsEPrn1-9Yfrsd8cvg_XD6RZctg',
   'À définir', 'A_DEFINIR', 'Marie Camara', 'MASTER')
on conflict (slug) do nothing;

-- ===== Abonnements des abonnés (étape 1 du cahier des charges du 12/12/2026) =====
-- Durées d'abonnement et leurs réductions (modifiables par le propriétaire dans le Master)
create table if not exists master_plans (
  code         text primary key,
  months       int not null,
  label        text not null,
  discount_pct int not null default 0 check (discount_pct between 0 and 50),
  updated_at   timestamptz not null default now()
);
insert into master_plans(code, months, label, discount_pct) values ('1M', 1, '1 mois', 0), ('3M', 3, '3 mois', 0), ('6M', 6, '6 mois', 10), ('12M', 12, '12 mois', 15) on conflict (code) do nothing;
-- Catalogue tarifaire : activité → catégorie (une ligne = une catégorie avec son prix mensuel).
-- Grille du 12/12/2026 (2e version), en BROUILLON tant que le propriétaire ne l'a pas validée dans le Master.
-- price_mode : FIXE (prix mensuel), A_PARTIR_DE (prix plancher, prix réel fixé par client), DEVIS (prix fixé par client uniquement)
create table if not exists master_sectors (
  code           text primary key,
  activity_code  text not null,
  activity_label text not null,
  label          text not null,
  description    text,
  price_mode     text not null default 'FIXE' check (price_mode in ('FIXE','A_PARTIR_DE','DEVIS')),
  monthly_price  bigint check (monthly_price is null or monthly_price > 0),
  currency       text not null default 'GNF',
  available      boolean not null default true,
  validated      boolean not null default false,
  sort           int not null default 0,
  updated_at     timestamptz not null default now()
);
insert into master_sectors(code, activity_code, activity_label, label, description, price_mode, monthly_price, sort) values
  ('BOULANGERIE', 'BOULANGERIE', 'Boulangerie et pâtisserie', 'Boulangerie et pâtisserie', 'Production, ventes, stock et caisse.', 'FIXE', 380000, 10),
  ('BOULANGERIE_EN_LIGNE', 'BOULANGERIE', 'Boulangerie et pâtisserie', 'Avec commandes en ligne', 'Tout ce qui précède, plus la boutique de commandes en ligne.', 'FIXE', 480000, 11),
  ('HABILLEMENT', 'BOUTIQUE', 'Boutiques', 'Boutique d''habillement', 'Ventes, tailles et couleurs, stock et caisse.', 'FIXE', 300000, 20),
  ('TELEPHONES', 'BOUTIQUE', 'Boutiques', 'Téléphones et accessoires', 'Ventes, numéros de série, garanties, stock et caisse.', 'FIXE', 350000, 21),
  ('DEPOT_PETIT', 'DEPOT', 'Dépôts et magasins', 'Petit dépôt / petit magasin', 'Entrées, sorties et état du stock.', 'FIXE', 200000, 30),
  ('DEPOT_GRAND', 'DEPOT', 'Dépôts et magasins', 'Grand dépôt / magasin structuré', 'Plusieurs emplacements, équipes et rapports.', 'FIXE', 350000, 31),
  ('RESTAURANT', 'RESTAURANT', 'Restauration', 'Restaurant', 'Commandes, cuisine, caisse et stock.', 'FIXE', 480000, 40),
  ('LOGISTIQUE', 'LOGISTIQUE', 'Logistique et transport', 'Logistique et transport', 'Selon la taille de l''entreprise, le nombre de véhicules et les fonctionnalités.', 'A_PARTIR_DE', 1000000, 50),
  ('MINIER', 'MINIER', 'Sociétés minières', 'Sociétés minières', 'Offre professionnelle premium.', 'DEVIS', null, 60)
on conflict (code) do nothing;
alter table master_subscribers add column if not exists preferred_plan text;
-- Demandes d'inscription venues de la page des offres : le choix et le prix affiché sont conservés ; rien n'est activé
create table if not exists master_signup_requests (
  id            bigserial primary key,
  created_at    timestamptz not null default now(),
  name          text not null,
  contact_name  text,
  phone         text not null,
  city          text,
  email         text,
  sector_code   text not null,
  plan_code     text not null,
  monthly_price bigint,
  amount        bigint,
  status        text not null default 'NOUVELLE', -- NOUVELLE, TRAITEE, REFUSEE
  subscriber_id bigint references master_subscribers(id),
  decided_at    timestamptz,
  note          text
);
alter table master_subscribers add column if not exists trial_start date;
alter table master_subscribers add column if not exists trial_end date;
alter table master_subscribers add column if not exists email text;
alter table master_subscribers add column if not exists stop_requested_at timestamptz;
alter table master_subscribers add column if not exists stop_reason text;
alter table master_subscribers add column if not exists sector_code text references master_sectors(code);
alter table master_subscribers add column if not exists custom_monthly_price bigint check (custom_monthly_price is null or custom_monthly_price > 0);
-- Paiements : un abonnement ne s'active QUE par un paiement confirmé (par le propriétaire, ou plus tard par le prestataire de paiement)
create table if not exists master_sub_payments (
  id            bigserial primary key,
  subscriber_id bigint not null references master_subscribers(id) on delete restrict,
  plan_code     text not null references master_plans(code),
  months        int not null,
  sector_code   text,
  monthly_price bigint,
  discount_pct  int not null default 0,
  amount        bigint not null,
  currency      text not null default 'GNF',
  status        text not null default 'EN_ATTENTE', -- EN_ATTENTE, CONFIRME, REFUSE
  method        text,
  reference     text,
  source        text not null default 'MASTER',   -- MASTER (saisi par le propriétaire), APPLICATION (demande du client), PRESTATAIRE
  period_start  date,
  period_end    date,
  invoice_no    text unique,
  created_at    timestamptz not null default now(),
  decided_at    timestamptz,
  note          text
);
create index if not exists master_sub_payments_sub on master_sub_payments (subscriber_id, created_at desc);
create sequence if not exists master_invoice_seq;
-- Historique complet de chaque abonné (jamais effacé)
create table if not exists master_sub_events (
  id            bigserial primary key,
  subscriber_id bigint not null references master_subscribers(id) on delete restrict,
  at            timestamptz not null default now(),
  kind          text not null,
  detail        text
);
create index if not exists master_sub_events_sub on master_sub_events (subscriber_id, at desc);
-- Messages au client : préparés automatiquement, envoyés seulement par un canal réellement configuré (sinon « non envoyé »)
create table if not exists master_sub_messages (
  id            bigserial primary key,
  subscriber_id bigint not null references master_subscribers(id) on delete restrict,
  at            timestamptz not null default now(),
  kind          text not null,
  channel       text,
  recipient     text,
  status        text not null, -- ENVOYE, ECHEC, NON_ENVOYE
  subject       text,
  body          text
);
create index if not exists master_sub_messages_sub on master_sub_messages (subscriber_id, at desc);
-- Rappels déjà traités (un seul par échéance et par étape)
create table if not exists master_sub_reminders (
  subscriber_id bigint not null references master_subscribers(id) on delete cascade,
  due_date      date not null,
  step          text not null,
  at            timestamptz not null default now(),
  primary key (subscriber_id, due_date, step)
);

-- ===== Centre de contrôle (15/12/2026) : registre des applications, protocole SYL-APP/1, notifications =====
-- connection : LICENCE (SYL-LOGISTIQUE, contrôle de licence /v1/check), LECTURE (raccordement en lecture seule des boulangeries),
--              PROTOCOLE (protocole commun signé SYL-APP/1 : /v1/app/sync, /v1/app/licence, /v1/app/evenement)
-- status : décision du propriétaire (EN_ATTENTE tant qu'elle n'est pas branchée) ; l'état « connectée » est calculé, jamais déclaré.
create table if not exists master_apps (
  code            text primary key,
  name            text not null,
  category        text,
  description     text,
  version         text,
  connection      text not null default 'PROTOCOLE' check (connection in ('LICENCE','LECTURE','PROTOCOLE')),
  status          text not null default 'EN_ATTENTE' check (status in ('ACTIVE','EN_ATTENTE','SUSPENDUE','RETIREE')),
  base_url        text,
  key_version     int not null default 1,
  last_seen_at    timestamptz,
  last_version    text,
  last_error      text,
  silence_signale boolean not null default false,
  sort            int not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
insert into master_apps(code, name, category, description, version, connection, status, base_url, sort) values
  ('SYL-LOGISTIQUE', 'SYL-LOGISTIQUE', 'Logistique et transport', 'Gestion logistique, transport, flotte et stock (licences activées par code).', null, 'LICENCE', 'ACTIVE', null, 10),
  ('SYL-BOULANGERIE', 'SYL Boulangerie-Pâtisserie', 'Boulangerie et pâtisserie', 'Applications des boulangeries clientes (Pain Doré, Éternel Délice), raccordées en lecture seule.', null, 'LECTURE', 'ACTIVE', null, 20),
  ('RESTO-GESTION', 'SYL RESTAURANT (RESTO GESTION)', 'Restauration', 'Gestion et commandes pour restaurants. Branchement par le protocole commun prévu sur la V2.', null, 'PROTOCOLE', 'EN_ATTENTE', 'https://resto-gestion.nabysy10.workers.dev', 30),
  ('SYL-MOBILE', 'SYL MOBILE', 'Téléphones et accessoires', 'Application de vente de téléphones (BARAKA ÉLECTRONIQUE MOBILE). Pas encore branchée.', null, 'PROTOCOLE', 'EN_ATTENTE', null, 40)
on conflict (code) do nothing;
alter table master_subscribers alter column app_url drop not null;
alter table master_subscribers add column if not exists app_code text references master_apps(code);
alter table master_subscribers add column if not exists external_id text;
alter table master_subscribers add column if not exists users_count int;
alter table master_subscribers add column if not exists app_status text;
alter table master_subscribers add column if not exists app_sub_end date;
alter table master_subscribers add column if not exists last_seen_at timestamptz;
create unique index if not exists master_subscribers_app_ext on master_subscribers(app_code, external_id) where external_id is not null;
update master_subscribers set app_code='SYL-BOULANGERIE' where slug in ('pain-dore','eternel-delice') and app_code is null;
-- Événements reçus des applications et anti-rejeu des requêtes signées
create table if not exists master_app_events (
  id            bigserial primary key,
  app_code      text not null references master_apps(code),
  subscriber_id bigint references master_subscribers(id),
  kind          text not null,
  message       text,
  at            timestamptz not null default now()
);
create table if not exists master_app_nonces (
  app_code text not null,
  nonce    text not null,
  at       timestamptz not null default now(),
  primary key (app_code, nonce)
);
-- Notifications du propriétaire (centre de notifications du Master) : une ligne = un événement réel
create table if not exists master_notifications (
  id      bigserial primary key,
  at      timestamptz not null default now(),
  kind    text not null,
  level   text not null default 'info' check (level in ('info','attention','urgent')),
  title   text not null,
  body    text,
  screen  text,
  ref     bigint,
  read_at timestamptz
);
create index if not exists master_notifications_unread on master_notifications(read_at, at desc);
