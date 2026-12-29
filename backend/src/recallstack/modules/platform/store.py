"""A unit of work binds the verified subject and a non-owner role to this transaction only."""

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import Depends, Request, Response
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from recallstack.modules.identity.presentation.dependencies import CurrentUserDependency
from recallstack.shared.database import DatabaseSessionFactory
from recallstack.shared.errors import AppError

type Row = dict[str, Any]


class Input(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, extra="forbid", str_strip_whitespace=True)


def error(status: int, detail: str) -> AppError:
    return AppError(
        error_type="platform-request", title="Platform request failed", status=status, detail=detail
    )


def required(row: Row | None) -> Row:
    if row is None:
        raise error(404, "Resource unavailable")
    return row


class Store:
    def __init__(self, session: AsyncSession, actor: UUID | None) -> None:
        self.session = session
        self.actor = actor

    async def rows(self, sql: str, **values: object) -> list[Row]:
        result = await self.session.execute(text(sql), {"actor": self.actor, **values})
        if not getattr(result, "returns_rows", True):
            return []
        return [{to_camel(k): v for k, v in row.items()} for row in result.mappings()]

    async def first(self, sql: str, **values: object) -> Row | None:
        rows = await self.rows(sql, **values)
        return rows[0] if rows else None

    async def one(self, sql: str, **values: object) -> Row:
        return required(await self.first(sql, **values))

    async def emit(self, kind: str, resource: UUID, key: str) -> None:
        await self.rows(
            """INSERT INTO event_outbox(event_type,aggregate_id,event_key)
            VALUES (:kind,:resource,:key) ON CONFLICT DO NOTHING""",
            kind=kind,
            resource=resource,
            key=key,
        )

    async def lock(self, scope: str) -> None:
        await self.rows(
            "SELECT pg_advisory_xact_lock(hashtextextended(:scope,0))",
            scope=f"{self.actor}/{scope}",
        )


@asynccontextmanager
async def unit(
    factory: DatabaseSessionFactory[AsyncSession],
    actor: UUID | None = None,
    *,
    worker: bool = False,
) -> AsyncIterator[Store]:
    async with factory.create_session() as session, session.begin():
        await session.execute(
            text("SET LOCAL ROLE reasonai_worker" if worker else "SET LOCAL ROLE reasonai_api")
        )
        await session.execute(text("SET LOCAL search_path = pg_catalog,reasonai_platform"))
        await session.execute(
            text("SELECT set_config('reasonai.actor', :id, true)"),
            {"id": str(actor) if actor else ""},
        )
        yield Store(session, actor)


def factory_for(request: Request) -> DatabaseSessionFactory[AsyncSession]:
    return cast(DatabaseSessionFactory[AsyncSession], request.app.state.database.session_factory)


async def personal(
    request: Request, response: Response, user: CurrentUserDependency
) -> AsyncIterator[Store]:
    response.headers["Cache-Control"] = "private, no-store"
    try:
        async with unit(factory_for(request), user.profile_id) as store:
            yield store
    except IntegrityError as exc:
        raise error(409, "Conflicting change. Refresh and try again.") from exc


async def public(request: Request, response: Response) -> AsyncIterator[Store]:
    response.headers["Cache-Control"] = "no-store"
    async with unit(factory_for(request)) as store:
        yield store


# Resolve the commit before sending an HTTP success.
Personal = Annotated[Store, Depends(personal, scope="function")]
Public = Annotated[Store, Depends(public, scope="function")]


def encode(model: BaseModel) -> str:
    return json.dumps(model.model_dump(mode="json", by_alias=True, exclude_unset=True))
