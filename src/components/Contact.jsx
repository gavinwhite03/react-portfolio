import React from 'react'

const EMAIL = 'gavinwhite0314@gmail.com'

const SOCIALS = [
  { label: 'LinkedIn', href: 'https://www.linkedin.com/in/gavin-white-40280a20a/' },
  { label: 'GitHub', href: 'https://github.com/gavinwhite03' },
  { label: 'Resume', href: 'https://publuu.com/flip-book/393551/891931' },
]

const inputCls =
  'w-full bg-navy-light/70 ring-1 ring-white/10 focus:ring-accent outline-none rounded-md px-4 py-3 text-light placeholder:text-slate'

const Contact = () => {
  return (
    <section name='contact' className='w-full bg-navy text-light'>
      <div className='max-w-[1000px] mx-auto px-6 pt-24 sm:pt-32 pb-12'>
        <h2 className='text-3xl sm:text-5xl font-bold leading-tight'>
          Thanks for stopping by, <span className='text-accent'>let's chat!</span>
        </h2>

        <div className='mt-14 grid md:grid-cols-[1fr_1.4fr] gap-12 md:gap-16'>
          <div className='space-y-10'>
            <div>
              <p className='eyebrow text-slate'>Contact me</p>
              <a href={`mailto:${EMAIL}`} className='mt-3 inline-block text-lg hover:text-accent transition-colors'>
                {EMAIL}
              </a>
            </div>
            <div>
              <p className='eyebrow text-slate'>Let's connect</p>
              <p className='mt-3 text-lg'>
                {SOCIALS.map((s, i) => (
                  <React.Fragment key={s.label}>
                    {i > 0 && <span className='mx-3 text-slate'>|</span>}
                    <a href={s.href} target='_blank' rel='noreferrer' className='hover:text-accent transition-colors'>
                      {s.label}
                    </a>
                  </React.Fragment>
                ))}
              </p>
            </div>
          </div>

          <form
            method='POST'
            action='https://getform.io/f/4b13f404-b51a-4458-a31d-249a8fe6813a'
            className='flex flex-col gap-4'
          >
            <div className='grid sm:grid-cols-2 gap-4'>
              <input className={inputCls} type='text' placeholder='Name' name='name' required />
              <input className={inputCls} type='email' placeholder='Email' name='email' required />
            </div>
            <textarea className={inputCls} name='message' rows='6' placeholder='Message' required></textarea>
            <button className='self-start mt-2 px-8 py-3 rounded-md bg-accent hover:bg-pink-700 text-white text-xs font-bold uppercase tracking-[0.25em] transition-colors'>
              Send
            </button>
          </form>
        </div>

        <p className='mt-24 text-center text-[11px] font-bold uppercase tracking-[0.3em] text-slate'>
          &copy;{new Date().getFullYear()} Gavin White
        </p>
      </div>
    </section>
  )
}

export default Contact
