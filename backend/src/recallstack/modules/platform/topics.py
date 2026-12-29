"""Opt-in bootstrap for Learn links. Run with a catalog operator on a reviewed database."""

import asyncio

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from recallstack.shared.config import get_settings
from recallstack.shared.database import Database

from .learn import LABS

NAMES = {
    "short-links": ("System Design", "URL shortening", "distributed systems"),
    "eviction-strategy": ("Low-Level Design", "cache eviction", "LRU", "caching"),
    "gridworld": ("Reinforcement Learning", "Bellman", "MDP"),
    "review-a-change": ("Code Review", "AI-assisted coding", "concurrency"),
}


async def seed(session: AsyncSession) -> None:
    await session.execute(
        text("""INSERT INTO public.domains(slug,name)
        VALUES('reasonai-labs','ReasonAI Labs') ON CONFLICT (slug) DO NOTHING""")
    )
    domain = (
        await session.execute(
            text("""SELECT id FROM public.domains
        WHERE slug='reasonai-labs' AND name='ReasonAI Labs'""")
        )
    ).scalar_one()
    for slug, (name, *aliases) in NAMES.items():
        args = {"domain": domain, "slug": slug, "name": name, "description": LABS[slug][2]}
        await session.execute(
            text("""INSERT INTO public.topics(domain_id,slug,name,description)
            VALUES(:domain,:slug,:name,:description) ON CONFLICT DO NOTHING"""),
            args,
        )
        await session.execute(
            text("""INSERT INTO reasonai_platform.topic_aliases(topic_id,alias)
            SELECT t.id,a FROM public.topics t CROSS JOIN unnest(CAST(:aliases AS text[])) a
            WHERE domain_id=:domain AND slug=:slug AND name=:name ON CONFLICT DO NOTHING"""),
            {**args, "aliases": aliases},
        )
    await session.execute(
        text("""INSERT INTO reasonai_platform.topic_edges
        (source_topic_id,target_topic_id,relation_type)
        SELECT a.id,b.id,'applies_to' FROM public.topics a JOIN public.topics b
          ON b.domain_id=a.domain_id WHERE a.domain_id=:domain AND a.slug='eviction-strategy'
          AND b.slug IN ('short-links','review-a-change') ON CONFLICT DO NOTHING"""),
        {"domain": domain},
    )


async def main() -> None:
    database = Database(get_settings())
    try:
        async with database.session_factory.create_session() as session, session.begin():
            await seed(session)
    finally:
        await database.close()


if __name__ == "__main__":
    asyncio.run(main())
