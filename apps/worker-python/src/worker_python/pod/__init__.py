"""Amazon POD (Delivery Order) renderer: JSON payload -> PDF + editable Excel.

See ``layout_contract.md`` in this package for the frozen layout contract.
"""

from worker_python.pod.errors import PodRenderError
from worker_python.pod.layout import ROWS_PER_PAGE, DeliveryOrderPlan, plan_delivery_order
from worker_python.pod.layout_workbook import (
    LAYOUT_VERSION,
    LAYOUT_WORKBOOK_MANIFEST_PATH,
    LAYOUT_WORKBOOK_PATH,
)
from worker_python.pod.render import (
    RenderedDeliveryOrder,
    render_delivery_order,
    render_delivery_order_pdf,
    render_delivery_order_xlsx,
    write_delivery_order,
)

__all__ = [
    "LAYOUT_VERSION",
    "LAYOUT_WORKBOOK_MANIFEST_PATH",
    "LAYOUT_WORKBOOK_PATH",
    "ROWS_PER_PAGE",
    "DeliveryOrderPlan",
    "PodRenderError",
    "RenderedDeliveryOrder",
    "plan_delivery_order",
    "render_delivery_order",
    "render_delivery_order_pdf",
    "render_delivery_order_xlsx",
    "write_delivery_order",
]
