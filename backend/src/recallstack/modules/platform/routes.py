from fastapi import APIRouter

from . import blog, feed, inbox, jobs, learn, profile

router = APIRouter()
for module in (profile, jobs, inbox, blog, feed, learn):
    router.include_router(module.router)
