import { randomBytes, scryptSync } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

function passwordHash(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

const defaultStatuses = [
  { code: 'sale', label: 'Vente', color: '#138a63', final: true, retry: false, countsConnected: true, position: 0, subMotifs: [] },
  { code: 'callback', label: 'Rappel', color: '#315efb', final: false, retry: true, countsConnected: true, position: 1, subMotifs: [] },
  { code: 'refusal', label: 'Refus : Pas intéressé', color: '#c34d55', final: true, retry: false, countsConnected: true, position: 2, subMotifs: [] },
  { code: 'too_expensive', label: 'Refus : Trop cher', color: '#c34d55', final: true, retry: false, countsConnected: true, position: 3, subMotifs: [] },
  { code: 'refusal_proximus', label: 'Refus : mécontent Proximus', color: '#c34d55', final: true, retry: false, countsConnected: true, position: 4, subMotifs: [] },
  { code: 'refusal_no_answer', label: 'Refus de répondre', color: '#c34d55', final: true, retry: false, countsConnected: true, position: 5, subMotifs: [] },
  {
    code: 'bad_target',
    label: 'Hors cible',
    color: '#c77918',
    final: true,
    retry: false,
    countsConnected: true,
    position: 6,
    subMotifs: [
      'Techniquement impossible',
      'Déjà client',
      'Âge',
      'Autres langues',
      'Gestion employeur',
      'Dette',
      'Full Proximus',
      'Administrateur de biens',
      'Non décisionnaire',
      'Quitte la Belgique',
    ],
  },
  { code: 'wrong_number', label: 'Faux Numéro', color: '#7a6fb0', final: true, retry: false, countsConnected: true, position: 7, subMotifs: [] },
  { code: 'out_of_service', label: 'Hors service, DNCM', color: '#7a6fb0', final: true, retry: false, countsConnected: false, position: 8, subMotifs: [] },
  { code: 'voicemail', label: 'Répondeur', color: '#8a94a6', final: false, retry: true, countsConnected: false, position: 9, subMotifs: [] },
  { code: 'no_answer', label: 'NRP', color: '#8a94a6', final: false, retry: true, countsConnected: false, position: 10, subMotifs: [] },
];

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL?.trim()) {
    throw new Error(
      'DATABASE_URL est manquante. Copiez apps/api/.env.example vers apps/api/.env, renseignez la connexion PostgreSQL, puis relancez bun run db:seed.',
    );
  }

  const admin = await prisma.user.upsert({
    where: { id: 'demo-admin' },
    update: {},
    create: {
      id: 'demo-admin',
      name: 'Administrateur démo',
      email: 'admin@demo.local',
      passwordHash: passwordHash('ChangeMe1!'),
      mustChangePassword: true,
      role: 'admin',
      team: 'Direction',
    },
  });

  const manager = await prisma.user.upsert({
    where: { id: 'demo-manager' },
    update: {},
    create: {
      id: 'demo-manager',
      name: 'Manager démo',
      email: 'manager@demo.local',
      passwordHash: passwordHash('ChangeMe1!'),
      mustChangePassword: true,
      role: 'manager',
      team: 'Prospection Belgique',
    },
  });

  const agents = await Promise.all(
    ['Alice Agent', 'Benoît Agent', 'Claire Agent'].map((name, index) =>
      prisma.user.upsert({
        where: { id: `demo-agent-${index + 1}` },
        update: {},
        create: {
          id: `demo-agent-${index + 1}`,
          name,
          email: `agent${index + 1}@demo.local`,
          passwordHash: passwordHash('ChangeMe1!'),
          mustChangePassword: true,
          role: 'agent',
          team: 'Prospection Belgique',
        },
      }),
    ),
  );

  const campaign = await prisma.campaign.upsert({
    where: { id: 'demo-fiber-be' },
    update: {},
    create: {
      id: 'demo-fiber-be',
      name: 'Fibre Belgique — Démo',
      status: 'active',
      mode: 'preview',
      hours: JSON.stringify({
        timezone: 'Europe/Brussels',
        mondayToFriday: { start: '09:00', end: '20:00' },
        saturday: { start: '10:00', end: '18:00' },
        sunday: null,
      }),
      scriptMarkdown: [
        '# Script fibre',
        'Bonjour, est-ce que j’ai bien en ligne le titulaire du foyer ?',
        'Je souhaite vérifier rapidement les options fibre disponibles à votre adresse.',
        'Ne pas insister en cas de refus.',
      ].join('\n'),
      retryRules: JSON.stringify({
        maxAttempts: 5,
        noAnswerMinutes: 120,
        voicemailMinutes: 1440,
        callbackMinutes: 180,
      }),
      wrapUpSeconds: 30,
      consentRequired: true,
      recordingEnabled: false,
    },
  });

  const existingCampaignAgents = await prisma.campaignAgent.findMany({
    where: { campaignId: campaign.id, agentId: { in: agents.map((agent) => agent.id) } },
    select: { agentId: true },
  });
  const assignedAgentIds = new Set(existingCampaignAgents.map(({ agentId }) => agentId));
  await prisma.campaignAgent.createMany({
    data: agents
      .filter((agent) => !assignedAgentIds.has(agent.id))
      .map((agent) => ({ campaignId: campaign.id, agentId: agent.id })),
  });

  const existingStatuses = await prisma.campaignStatusConfig.findMany({
    where: { campaignId: campaign.id },
    select: { code: true },
  });
  const existingStatusCodes = new Set(existingStatuses.map(({ code }) => code));
  await prisma.campaignStatusConfig.createMany({
    data: defaultStatuses
      .filter((status) => !existingStatusCodes.has(status.code))
      .map((status) => ({
        ...status,
        id: `demo-status-${status.code}`,
        campaignId: campaign.id,
        subMotifs: JSON.stringify(status.subMotifs),
      })),
  });

  const leads = Array.from({ length: 200 }, (_, index) => {
    const phone = `0470${String(index).padStart(6, '0')}`;
    return {
      id: `demo-lead-${String(index + 1).padStart(3, '0')}`,
      name: `Prospect fictif ${index + 1}`,
      phone,
      normalizedPhones: JSON.stringify([`+32${phone.slice(1)}`]),
      email: `prospect${index + 1}@example.invalid`,
      postalCode: String(1000 + (index % 900)).padStart(4, '0'),
      address: `${index + 1} rue fictive, Belgique`,
      currentProvider: ['Proximus', 'Orange', 'Telenet', 'Scarlet'][index % 4],
      housing: index % 2 === 0 ? 'Maison' : 'Appartement',
      fiberInterest: index % 3 === 0 ? 'Élevé' : 'Inconnu',
      fiberEligibility: index % 4 === 0 ? 'À confirmer' : 'Éligible',
      age: 25 + (index % 55),
      receivedAt: new Date(Date.now() - index * 36_000_000),
      data: JSON.stringify({ sourceDemo: true, priority: index % 10 === 0 ? 'high' : 'normal' }),
    };
  });

  const existingLeads = await prisma.lead.findMany({
    where: { id: { in: leads.map(({ id }) => id) } },
    select: { id: true },
  });
  const existingLeadIds = new Set(existingLeads.map(({ id }) => id));
  const newLeads = leads.filter(({ id }) => !existingLeadIds.has(id));
  await prisma.lead.createMany({ data: newLeads });

  const existingCampaignLeads = await prisma.campaignLead.findMany({
    where: { campaignId: campaign.id, leadId: { in: leads.map(({ id }) => id) } },
    select: { leadId: true },
  });
  const campaignLeadIds = new Set(existingCampaignLeads.map(({ leadId }) => leadId));
  await prisma.campaignLead.createMany({
    data: leads
      .map((lead, index) => ({
        id: `demo-campaign-lead-${String(index + 1).padStart(3, '0')}`,
        campaignId: campaign.id,
        leadId: lead.id,
        assignedAgentId: index % 5 === 0 ? null : agents[index % agents.length].id,
        position: index,
      }))
      .filter(({ leadId }) => !campaignLeadIds.has(leadId)),
  });

  const stateLogIds = agents.map((agent) => `demo-state-${agent.id}`);
  const existingStateLogs = await prisma.agentStateLog.findMany({
    where: { id: { in: stateLogIds } },
    select: { id: true },
  });
  const existingStateLogIds = new Set(existingStateLogs.map(({ id }) => id));
  await prisma.agentStateLog.createMany({
    data: agents
      .map((agent) => ({
        id: `demo-state-${agent.id}`,
        agentId: agent.id,
        campaignId: campaign.id,
        state: 'OFFLINE',
      }))
      .filter(({ id }) => !existingStateLogIds.has(id)),
  });

  await prisma.auditLog.upsert({
    where: { id: 'demo-seed-audit' },
    update: {},
    create: {
      id: 'demo-seed-audit',
      actorId: admin.id,
      action: 'seed.created',
      entityType: 'campaign',
      entityId: campaign.id,
      details: JSON.stringify({ leadCount: 200, note: 'Données entièrement fictives' }),
    },
  });

  await prisma.dncEntry.upsert({
    where: { id: 'demo-dnc-entry' },
    update: {},
    create: {
      id: 'demo-dnc-entry',
      phone: '0470000000',
      normalizedPhone: '+32470000000',
      source: 'demo',
      reason: 'Entrée fictive de test',
    },
  });

  console.log(`Seed prêt: admin=${admin.email}, manager=${manager.email}, agents=${agents.length}, leads=200`);
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Échec du seed: ${message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
