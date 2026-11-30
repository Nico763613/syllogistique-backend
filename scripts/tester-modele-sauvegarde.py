#!/usr/bin/env python3
"""Exécute TEL QUEL le modèle deploy/sauvegarde-client.yml sur une base de TEST, hors GitHub Actions.

Usage : SOURCE_URL=<base de test remplie> TEST_URL=<serveur PostgreSQL jetable, sans nom de base> \
        python3 scripts/tester-modele-sauvegarde.py

Preuves produites :
  1. le garde-fou refuse un dépôt public et accepte un dépôt privé ;
  2. les étapes outils, copie, restauration de contrôle et chiffrement réussissent ;
  3. la copie chiffrée est illisible sans la clé, puis se déchiffre et se relit avec une clé jetable.
Aucune base réelle n'est utilisée : SOURCE_URL doit pointer vers localhost.
"""
import os, subprocess, sys, tempfile, yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLIENT = 'pilote'
src, test = os.environ.get('SOURCE_URL', ''), os.environ.get('TEST_URL', '')
if 'localhost' not in src or 'localhost' not in test:
    sys.exit('ARRÊT : SOURCE_URL et TEST_URL doivent désigner des bases de test locales.')

wf = yaml.safe_load(open(os.path.join(ROOT, 'deploy', 'sauvegarde-client.yml')).read().replace('CLIENT_A_REMPLACER', CLIENT))
steps = wf['jobs']['backup']['steps']
work = tempfile.mkdtemp(prefix='modele-sauvegarde-')
bindir = os.path.join(work, 'bin'); os.makedirs(bindir)
genv, summary = os.path.join(work, 'github_env'), os.path.join(work, 'summary')
open(genv, 'w').close()

def gh_shim(private):  # remplace « gh » : seule la question « dépôt privé ? » est posée par le garde-fou
    with open(os.path.join(bindir, 'gh'), 'w') as f:
        f.write('#!/bin/sh\necho %s\n' % ('true' if private else 'false'))
    os.chmod(os.path.join(bindir, 'gh'), 0o755)

def run(step):
    env = dict(os.environ, DATABASE_URL=src, TEST_URL=test, GITHUB_ENV=genv, GITHUB_STEP_SUMMARY=summary,
               PATH=bindir + ':' + os.environ['PATH'])
    for line in open(genv):
        if '=' in line:
            k, v = line.rstrip('\n').split('=', 1); env[k] = v
    script = step['run'].replace('${{ github.repository }}', 'test/modele')
    return subprocess.run(['bash', '-e', '-c', script], cwd=work, env=env).returncode

ok = True
def check(cond, label):
    global ok
    print(('OK   ' if cond else 'ÉCHEC ') + label, flush=True)
    ok = ok and cond

garde = next(s for s in steps if s.get('name', '').startswith('Garde-fous'))
gh_shim(False); check(run(garde) != 0, 'Garde-fou : refus si le dépôt est public')
gh_shim(True);  check(run(garde) == 0, 'Garde-fou : accepté si le dépôt est privé et l\'adresse directe')

# Clé jetable portant le nom de la vraie clé publique (la vraie reste dans le dépôt de sauvegardes)
subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '1', '-subj', '/CN=test-modele',
                '-keyout', os.path.join(work, '..', 'cle-privee-jetable.pem'), '-out', os.path.join(work, 'sauvegardes-cle-publique.pem')],
               check=True, capture_output=True)

for s in steps:
    n = s.get('name', '')
    if 'run' not in s or n.startswith('Garde-fous') or n.startswith('Alerte'):
        continue
    check(run(s) == 0, 'Étape « %s »' % n)
    if not ok:
        sys.exit(1)

cms = [f for f in os.listdir(work) if f.endswith('.dump.cms')]
check(len(cms) == 1, 'Une seule copie chiffrée produite : %s' % (cms[0] if cms else '—'))
check(not os.path.exists(os.path.join(work, 'backup.dump')), 'Copie en clair effacée après chiffrement')
cms = cms[0]  # chemins relatifs : les outils PostgreSQL tournent dans un conteneur qui ne voit que le dossier courant
pgr = ['/tmp/pg16bin/pg_restore']
check(subprocess.run(pgr + ['--list', cms], capture_output=True, cwd=work).returncode != 0, 'Copie chiffrée illisible sans la clé')
clair = 'dechiffre.dump'
check(subprocess.run(['openssl', 'cms', '-decrypt', '-binary', '-inform', 'DER', '-in', cms,
                      '-inkey', os.path.join(work, '..', 'cle-privee-jetable.pem'), '-out', clair], cwd=work).returncode == 0,
      'Déchiffrement avec la clé privée')
liste = subprocess.run(pgr + ['--list', clair], capture_output=True, text=True, cwd=work)
tables = sum(1 for l in liste.stdout.splitlines() if ' TABLE DATA ' in l)
check(liste.returncode == 0 and tables > 0, 'Copie déchiffrée lisible : %d tables avec données' % tables)
print(open(summary).read())
os.remove(os.path.join(work, clair)); os.remove(os.path.join(work, '..', 'cle-privee-jetable.pem'))
sys.exit(0 if ok else 1)
