/*
 * Roomsville booking widget (Stage 18.13). Paste on any website:
 *
 *   <div data-roomsville-booking></div>
 *   <script src="https://your-hotel.roomsville.com/widget.js" async></script>
 *
 * Options on the script tag:
 *   data-hotel="your-hotel"   the property's address (needed only on a single Roomsville site)
 *   data-theme="light|dark"   fix the colours (default: follow the visitor's device)
 *   data-open="same"          open the booking in this page instead of a new tab
 *   data-target="#css-selector"  where to put the widget (default: the first [data-roomsville-booking],
 *                             or just before the script tag)
 *
 * The widget is an iframe served by Roomsville: it holds no rooms and takes no payment itself. Booking opens the
 * property's own booking site. It sends only its height to this page.
 */
(function () {
  var script = document.currentScript
  if (!script || !script.src) return
  var origin = new URL(script.src).origin
  var attr = function (name) { return script.getAttribute('data-' + name) || '' }

  var host = null
  var selector = attr('target')
  if (selector) { try { host = document.querySelector(selector) } catch (e) { host = null } }
  if (!host) host = document.querySelector('[data-roomsville-booking]:not([data-roomsville-ready])')
  if (!host) {
    host = document.createElement('div')
    script.parentNode.insertBefore(host, script)
  }
  host.setAttribute('data-roomsville-ready', '')

  var id = 'rv-' + Math.random().toString(36).slice(2, 10)
  var params = new URLSearchParams()
  if (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(attr('hotel'))) params.set('hotel', attr('hotel'))
  if (attr('theme') === 'light' || attr('theme') === 'dark') params.set('theme', attr('theme'))
  if (attr('open') === 'same') params.set('open', 'same')
  params.set('frame', id)

  var frame = document.createElement('iframe')
  frame.src = origin + '/widget?' + params.toString()
  frame.title = 'Check availability and book'
  frame.setAttribute('allowtransparency', 'true')
  frame.style.cssText = 'display:block;width:100%;max-width:100%;height:440px;border:0;border-radius:24px;background:transparent;color-scheme:normal'
  host.appendChild(frame)

  window.addEventListener('message', function (event) {
    var data = event.data
    if (event.origin !== origin || event.source !== frame.contentWindow || !data || data.type !== 'roomsville:resize' || data.frame !== id) return
    var height = Number(data.height)
    if (height > 0 && height < 4000) frame.style.height = Math.ceil(height) + 'px'
  })
})()
