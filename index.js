require('./env'); // يقرأ .env
const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Events, EmbedBuilder, PermissionFlagsBits, Options } = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) { console.error('❌ ضع توكن البوت في متغير البيئة DISCORD_TOKEN'); process.exit(1); }

const PREFIX = '$';
const REFRESH_MS = 60000; // كل دقيقة، ويعدّل الرسالة فقط إذا تغيّر شي فعلاً

/* لازم تفعّل من Developer Portal > Bot: Server Members Intent + Presence Intent + Message Content Intent */
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildPresences, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  makeCache: Options.cacheWithLimits({ MessageManager: 0, ReactionManager: 0, ReactionUserManager: 0, GuildEmojiManager: 0, GuildStickerManager: 0, StageInstanceManager: 0, GuildScheduledEventManager: 0, GuildInviteManager: 0, GuildBanManager: 0 }),
});

/* التخزين: نفس صيغة database.json القديمة { "statusMsg_<id>": { guildId, channelId, messageId, roleId } } */
const FILE = path.join(__dirname, 'database.json');
let db = {};
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* أول تشغيل */ }
let timer = null;
const flush = () => { try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(db)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { console.error('save failed:', e.message); } };
const save = () => { if (!timer) timer = setTimeout(() => { timer = null; flush(); }, 3000); };
process.on('exit', () => { if (timer) flush(); });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));

const ONLINE = new Set(['online', 'idle', 'dnd']);
const isOnline = m => ONLINE.has(m.presence?.status);

function build(role) {
  const members = [...role.members.values()];
  const on = members.filter(isOnline).length;
  const ratio = members.length ? on / members.length : 0;
  let desc = members.map(m => `- ${m} ${isOnline(m) ? '✅' : '❌'}`).join('\n') || 'لا يوجد بوتات في هذه الرتبة.';
  if (desc.length > 4000) desc = desc.slice(0, 3990).replace(/\n[^\n]*$/, '') + '\n…';
  return new EmbedBuilder().setTitle(`حالة بوتات ${role.name}`.slice(0, 256)).setDescription(desc)
    .setColor(ratio > 0.5 ? 0x57f287 : ratio > 0.2 ? 0xfee75c : 0xed4245);
}

const fetched = new Set(); // السيرفرات اللي حمّلنا أعضاءها
const ensureMembers = async g => { if (fetched.has(g.id)) return; fetched.add(g.id); await g.members.fetch().catch(e => { fetched.delete(g.id); console.warn('members fetch:', g.id, e.message); }); };

const sigs = new Map(), msgs = new Map(); // آخر شكل أرسلناه + كاش الرسالة (نجيبها مرة وحدة)
async function tick() {
  for (const [key, v] of Object.entries(db)) {
    if (!key.startsWith('statusMsg_')) continue;
    try {
      const guild = client.guilds.cache.get(v.guildId);
      if (!guild) continue;
      const role = guild.roles.cache.get(v.roleId);
      if (!role) { delete db[key]; save(); console.warn('الرتبة انحذفت، أُزيلت الرسالة من التحديث:', v.messageId); continue; }
      await ensureMembers(guild);
      const embed = build(role), sig = JSON.stringify(embed.toJSON());
      if (sigs.get(v.messageId) === sig) continue; // ما تغيّر شي = ما فيه طلب لديسكورد
      let msg = msgs.get(v.messageId);
      if (!msg) {
        const ch = guild.channels.cache.get(v.channelId) ?? await guild.channels.fetch(v.channelId);
        msg = await ch.messages.fetch(v.messageId);
        msgs.set(v.messageId, msg);
      }
      await msg.edit({ embeds: [embed.setTimestamp()] });
      sigs.set(v.messageId, sig);
    } catch (e) {
      if (e.code === 10008 || e.code === 10003) { delete db[key]; save(); msgs.delete(v.messageId); sigs.delete(v.messageId); console.warn('الرسالة/الروم انحذف، أُزيل من التحديث:', v.messageId); }
      else console.error('⚠️ فشل تحديث', v.messageId, e.message);
    }
  }
}
const loop = async () => { try { await tick(); } catch (e) { console.error(e); } setTimeout(loop, REFRESH_MS); };

client.once(Events.ClientReady, () => { console.log(`✅ Logged in as ${client.user.tag}`); loop(); });

client.on(Events.MessageCreate, async message => {
  try {
    if (message.author.bot || !message.guild || !message.content.startsWith(PREFIX)) return;
    const [cmd, ...args] = message.content.slice(PREFIX.length).trim().split(/\s+/);
    if (cmd !== 'send-status') return;
    if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) return void message.reply('❌ هذا الأمر للإدارة فقط.');
    const role = message.guild.roles.cache.get((args[0] || '').replace(/[<@&>]/g, ''));
    if (!role) return void message.reply('❌ اكتب: `$send-status @الرتبة`');
    await ensureMembers(message.guild);
    const embed = build(role), sig = JSON.stringify(embed.toJSON());
    const sent = await message.channel.send({ embeds: [embed.setTimestamp()], allowedMentions: { parse: [] } });
    db[`statusMsg_${sent.id}`] = { guildId: message.guild.id, channelId: message.channel.id, messageId: sent.id, roleId: role.id };
    msgs.set(sent.id, sent); sigs.set(sent.id, sig); save();
  } catch (e) { console.error('send-status:', e.message); }
});

process.on('unhandledRejection', e => console.error('unhandledRejection:', e));
client.login(TOKEN).catch(e => { console.error('فشل تسجيل الدخول:', e.message); process.exit(1); });
