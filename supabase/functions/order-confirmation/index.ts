// Gem Food: order confirmation email
// Called by the checkout with { order_id }. The order is read from the database
// (the prices there are the ones the database calculated), so the browser can't
// change what the email says or who gets it.
//
// Secrets (Supabase > Edge Functions > Secrets), one of these two:
//   GMAIL_USER + GMAIL_APP_PASSWORD   -> sends through a Gmail account (works without a domain)
//   RESEND_API_KEY + EMAIL_FROM       -> sends through Resend (needs a verified domain)
// Optional setting in the settings table: order_notify_email (restaurant gets a copy)

import { createClient } from 'npm:@supabase/supabase-js@2.45.4'
import { SMTPClient } from 'https://deno.land/x/denomailer@1.6.0/mod.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const money = (n: number) => '$' + Number(n || 0).toFixed(2)
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

function emailHtml(o: any) {
  const rows = (o.items || []).map((i: any) => {
    const opts = (i.selectedOptions || []).map((x: any) => esc(x.optionName)).join(', ')
    return `<tr><td style="padding:6px 0">${i.quantity} × ${esc(i.name)}${opts ? `<br><span style="color:#888;font-size:12px">${opts}</span>` : ''}</td>
      <td style="padding:6px 0;text-align:right">${money(i.lineTotal)}</td></tr>`
  }).join('')
  const how = o.order_type === 'delivery'
    ? `Delivery to: ${esc(o.customer_address)}`
    : 'Pickup at Gem Food, 2800 38th Ave N, St. Petersburg, FL 33713'
  return `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#1A1A1A">
  <div style="background:#F26A1B;color:#fff;padding:18px 22px;border-radius:12px 12px 0 0">
    <div style="font-size:20px;font-weight:bold">Gem Food</div><div style="font-size:13px">100% Halal Food</div></div>
  <div style="border:1px solid #eee;border-top:0;padding:22px;border-radius:0 0 12px 12px">
    <p>Hi ${esc(o.customer_name) || 'there'},</p>
    <p>Thank you for your order! We've received it and will start preparing it soon.</p>
    <p style="font-size:18px;font-weight:bold;margin:18px 0 6px">Order ${esc(o.order_number)}</p>
    <p style="margin:0 0 14px;color:#555">${how}</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px">${rows}
      ${Number(o.delivery_fee) > 0 ? `<tr><td style="padding:6px 0">Delivery fee</td><td style="text-align:right">${money(o.delivery_fee)}</td></tr>` : ''}
      <tr><td style="padding:10px 0;border-top:1px solid #eee;font-weight:bold">Total (incl. 7% sales tax)</td>
          <td style="padding:10px 0;border-top:1px solid #eee;text-align:right;font-weight:bold">${money(o.total)}</td></tr>
    </table>
    ${o.notes ? `<p style="color:#555;font-size:13px">Notes: ${esc(o.notes)}</p>` : ''}
    <p style="font-size:13px;color:#555;margin-top:20px">Questions? Call us at +1 727-954-0001.</p>
  </div></div>`
}

async function send(to: string[], subject: string, html: string) {
  const resendKey = Deno.env.get('RESEND_API_KEY')
  if (resendKey) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: Deno.env.get('EMAIL_FROM') || 'Gem Food <orders@resend.dev>', to, subject, html }),
    })
    if (!r.ok) throw new Error('resend ' + r.status + ' ' + (await r.text()))
    return
  }
  const user = Deno.env.get('GMAIL_USER'), pass = Deno.env.get('GMAIL_APP_PASSWORD')
  if (!user || !pass) throw new Error('no email account configured')
  const client = new SMTPClient({ connection: { hostname: 'smtp.gmail.com', port: 465, tls: true, auth: { username: user, password: pass } } })
  try {
    await client.send({ from: `Gem Food <${user}>`, to, subject, html, content: 'auto' })
  } finally {
    await client.close()
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
  try {
    const { order_id } = await req.json().catch(() => ({}))
    if (!order_id) return json({ error: 'order_id required' }, 400)

    const url = Deno.env.get('SUPABASE_URL')!
    // Who is asking: must be the signed-in customer who placed the order
    const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })
    const { data: { user } } = await asUser.auth.getUser()
    if (!user) return json({ error: 'not signed in' }, 401)

    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const { data: order } = await admin.from('orders').select('*').eq('id', order_id).maybeSingle()
    if (!order || order.user_id !== user.id) return json({ error: 'order not found' }, 404)
    if (order.confirmation_sent_at) return json({ ok: true, already: true })
    // created_at is stored in UTC without a time zone mark
    const placed = new Date(String(order.created_at).replace(' ', 'T') + (String(order.created_at).match(/Z|[+-]\d\d:?\d\d$/) ? '' : 'Z'))
    if (Date.now() - placed.getTime() > 30 * 60 * 1000) {
      return json({ error: 'too late' }, 400)
    }

    const to = [order.customer_email || user.email].filter(Boolean) as string[]
    if (!to.length) return json({ error: 'no email' }, 400)
    await send(to, `Your Gem Food order ${order.order_number}`, emailHtml(order))

    const { data: s } = await admin.from('settings').select('value').eq('key', 'order_notify_email').maybeSingle()
    if (s?.value) {
      await send([s.value], `New order ${order.order_number} (${order.order_type}) ${money(order.total)}`, emailHtml(order))
        .catch((e) => console.log('restaurant copy failed', e))
    }

    await admin.from('orders').update({ confirmation_sent_at: new Date().toISOString() }).eq('id', order_id)
    return json({ ok: true })
  } catch (e) {
    console.log('order-confirmation error', e)
    return json({ error: String(e) }, 500)
  }
})
